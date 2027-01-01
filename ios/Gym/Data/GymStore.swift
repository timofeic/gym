import Foundation
import GymCore
import PostgREST

/// All reads and writes to Supabase, as the signed-in user. Row level
/// security on the server limits every query to that user's data.
struct GymStore: Sendable {
    let db: PostgrestClient
    let userId: UUID

    init(config: AppConfig, accessToken: String, userId: UUID) {
        self.userId = userId
        db = PostgrestClient(
            url: config.supabaseURL.appending(path: "rest/v1"),
            headers: ["apikey": config.supabaseAnonKey, "Authorization": "Bearer \(accessToken)"],
            logger: nil
        )
    }

    // MARK: Exercises and categories

    func exercises() async throws -> [Exercise] {
        let all: [Exercise] = try await db.from("exercises").select().order("name").execute().value
        return Library.visible(all, for: userId)
    }

    func categories() async throws -> [GymCore.Category] {
        try await db.from("categories").select("id, name").order("name").execute().value
    }

    private struct ExerciseRow: Encodable {
        let id: UUID, name: String, sets: Int, reps: Int, weight: Double, categories: [String]
        let user_id: UUID?, parent_exercise_id: UUID?, is_default: Bool
        init(_ e: Exercise) {
            id = e.id; name = e.name; sets = e.sets; reps = e.reps; weight = e.weight; categories = e.categories
            user_id = e.userId; parent_exercise_id = e.parentExerciseId; is_default = e.isDefault
        }
    }

    func addExercise(_ exercise: Exercise) async throws {
        var e = exercise
        e.userId = userId
        e.isDefault = false
        e.parentExerciseId = nil
        try await db.from("exercises").insert(ExerciseRow(e)).execute()
    }

    func saveEdit(original: Exercise, edited: Exercise) async throws {
        switch Library.planEdit(original: original, edited: edited, userId: userId) {
        case .createCopy(let copy):
            try await db.from("exercises").insert(ExerciseRow(copy)).execute()
        case .update(let e):
            struct Changes: Encodable { let name: String, sets: Int, reps: Int, weight: Double, categories: [String] }
            try await db.from("exercises")
                .update(Changes(name: e.name, sets: e.sets, reps: e.reps, weight: e.weight, categories: e.categories))
                .eq("id", value: e.id)
                .execute()
        }
    }

    enum DeleteError: ExplainedError {
        case usedInWorkouts, usedInGoals
        var title: String { "Can't delete this exercise" }
        var errorDescription: String? {
            switch self {
            case .usedInWorkouts: "This exercise is in past workouts, so it can't be deleted."
            case .usedInGoals: "This exercise has a 1RM goal. Delete that goal first, on the Goals tab."
            }
        }
    }

    /// Deletes a custom exercise. One a goal uses isn't deleted (the database
    /// refuses too), so a goal never disappears with its exercise.
    func deleteExercise(_ exercise: Exercise) async throws {
        try await refuseIfInWorkouts(exercise)
        if exercise.parentExerciseId == nil {
            struct GoalRef: Decodable { let id: UUID }
            let goals: [GoalRef] = try await db.from("goals").select("id")
                .eq("exercise_id", value: exercise.id).limit(1).execute().value
            if !goals.isEmpty { throw DeleteError.usedInGoals }
        }
        try await db.from("exercises").delete().eq("id", value: exercise.id).execute()
    }

    /// Deleting an edited copy brings back the built-in it came from. Goals on
    /// the copy move to the built-in (a trigger in the database does it).
    func resetToDefault(_ exercise: Exercise) async throws {
        guard exercise.parentExerciseId != nil else { return }
        try await deleteExercise(exercise)
    }

    private func refuseIfInWorkouts(_ exercise: Exercise) async throws {
        struct Ref: Decodable { let workout_id: UUID }
        let uses: [Ref] = try await db.from("workout_exercises").select("workout_id")
            .eq("exercise_id", value: exercise.id).limit(1).execute().value
        if !uses.isEmpty { throw DeleteError.usedInWorkouts }
    }

    func addCategory(_ name: String) async throws {
        struct Row: Encodable { let name: String }
        try await db.from("categories").insert(Row(name: name.trimmingCharacters(in: .whitespaces))).execute()
    }

    /// Renames (`to` non-nil) or deletes a category, and fixes every exercise
    /// this person sees that uses it. Built-ins become their own edited copy.
    func changeCategory(_ category: GymCore.Category, to newName: String?) async throws {
        let plans = Library.planRecategorise(try await exercises(), from: category.name, to: newName, userId: userId)
        for plan in plans {
            switch plan {
            case .createCopy(let copy):
                try await db.from("exercises").insert(ExerciseRow(copy)).execute()
            case .update(let e):
                struct Update: Encodable { let categories: [String] }
                try await db.from("exercises").update(Update(categories: e.categories)).eq("id", value: e.id).execute()
            }
        }
        if let newName {
            struct Rename: Encodable { let name: String }
            try await db.from("categories").update(Rename(name: newName)).eq("id", value: category.id).execute()
        } else {
            try await db.from("categories").delete().eq("id", value: category.id).execute()
        }
    }

    // MARK: Workouts

    private struct WorkoutRow: Decodable {
        struct Entry: Decodable {
            struct Ex: Decodable { let id: UUID; let name: String; let categories: [String]? }
            let exercise_id: UUID, sets: Int, reps: Int, weight: Double
            let exercises: Ex?
        }
        let id: UUID
        let date: Date
        let workout_exercises: [Entry]

        var workout: Workout {
            Workout(id: id, date: date, entries: workout_exercises.map {
                WorkoutEntry(exerciseId: $0.exercise_id, name: $0.exercises?.name ?? "Exercise",
                             categories: $0.exercises?.categories ?? [], sets: $0.sets, reps: $0.reps, weight: $0.weight)
            })
        }
    }

    private static let workoutColumns = "id, date, workout_exercises(exercise_id, sets, reps, weight, exercises(id, name, categories))"

    func recentWorkouts(limit: Int = 10) async throws -> [Workout] {
        let rows: [WorkoutRow] = try await db.from("workouts").select(Self.workoutColumns)
            .order("date", ascending: false).limit(limit).execute().value
        return rows.map(\.workout)
    }

    func workouts(since: Date) async throws -> [Workout] {
        let rows: [WorkoutRow] = try await db.from("workouts").select(Self.workoutColumns)
            .gte("date", value: since).order("date").execute().value
        return rows.map(\.workout)
    }

    func allWorkouts() async throws -> [Workout] {
        let rows: [WorkoutRow] = try await db.from("workouts").select(Self.workoutColumns)
            .order("date").execute().value
        return rows.map(\.workout)
    }

    private struct EntryRow: Encodable {
        let workout_id: UUID, exercise_id: UUID, sets: Int, reps: Int, weight: Double
    }

    /// Saves a new workout. Values are clamped to the logging limits.
    @discardableResult
    func addWorkout(entries: [WorkoutEntry], date: Date = Date()) async throws -> UUID {
        struct New: Encodable { let user_id: UUID; let date: Date }
        struct Created: Decodable { let id: UUID }
        let created: Created = try await db.from("workouts").insert(New(user_id: userId, date: date))
            .select("id").single().execute().value
        try await insertEntries(entries, into: created.id)
        return created.id
    }

    func updateWorkout(_ workout: Workout) async throws {
        struct Change: Encodable { let date: Date }
        try await db.from("workouts").update(Change(date: workout.date)).eq("id", value: workout.id).execute()
        try await db.from("workout_exercises").delete().eq("workout_id", value: workout.id).execute()
        try await insertEntries(workout.entries, into: workout.id)
    }

    func deleteWorkout(_ workout: Workout) async throws {
        try await db.from("workout_exercises").delete().eq("workout_id", value: workout.id).execute()
        try await db.from("workouts").delete().eq("id", value: workout.id).execute()
    }

    private func insertEntries(_ entries: [WorkoutEntry], into workoutId: UUID) async throws {
        guard !entries.isEmpty else { return }
        let rows = entries.map(Limits.clamp).map {
            EntryRow(workout_id: workoutId, exercise_id: $0.exerciseId, sets: $0.sets, reps: $0.reps, weight: $0.weight)
        }
        try await db.from("workout_exercises").insert(rows).execute()
    }

    // MARK: Goals and body measurements

    func goals() async throws -> [Goal] {
        try await db.from("goals").select().order("created_at").execute().value
    }

    /// The newest readings, returned oldest first. Read newest first, a page
    /// at a time, because the server returns at most 1000 rows a request:
    /// asking oldest first with one big limit dropped the newest readings once
    /// Apple Health had imported more than that. 10,000 is years of daily
    /// weigh-ins, more than any screen shows.
    func measurements() async throws -> [BodyMeasurement] {
        let db = db
        let newestFirst: [BodyMeasurement] = try await Paging.collect(pageSize: 1000, maxRows: 10_000) { from, to in
            try await db.from("body_measurements").select("id, kind, value, measured_at, source, source_sample_id, note")
                .is("deleted_at", value: nil)
                .order("measured_at", ascending: false).order("id").range(from: from, to: to).execute().value
        }
        // Oldest first; readings at the same moment by id, like the connector, so both pick the same latest.
        return newestFirst.sorted { $0.measuredAt != $1.measuredAt ? $0.measuredAt < $1.measuredAt : $0.id.uuidString < $1.id.uuidString }
    }

    /// The earliest reading of a kind on or after `since`, asked of the server
    /// directly so a long history (more than the app pages in) can't move it.
    func firstMeasurement(kind: String, since: Date) async throws -> BodyMeasurement? {
        let rows: [BodyMeasurement] = try await db.from("body_measurements")
            .select("id, kind, value, measured_at, source, source_sample_id, note")
            .is("deleted_at", value: nil).eq("kind", value: kind).gte("measured_at", value: since)
            .order("measured_at").order("id").limit(1).execute().value
        return rows.first
    }

    /// How many workouts fall after `after` and up to `upTo`. A count, so no row limit applies.
    func workoutCount(after: Date, upTo: Date) async throws -> Int {
        try await db.from("workouts").select("id", head: true, count: .exact)
            .gt("date", value: after).lte("date", value: upTo).execute().count ?? 0
    }

    /// Every field a goal's editor can change. Nil dates and notes are sent as
    /// null, so clearing them in the editor clears them in the database.
    private struct GoalFields: Encodable {
        let goal: Goal
        var userId: UUID?
        var updatedAt: Date?
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(goal.metric, forKey: .metric)
            try c.encode(goal.exerciseId, forKey: .exercise_id)
            try c.encode(goal.startValue, forKey: .start_value)
            try c.encode(goal.targetValue, forKey: .target_value)
            try c.encode(goal.targetDate, forKey: .target_date)
            try c.encode(goal.status.rawValue, forKey: .status)
            try c.encode(goal.note, forKey: .note)
            try c.encode(goal.achievedAt, forKey: .achieved_at)
            try c.encodeIfPresent(userId, forKey: .user_id)
            try c.encodeIfPresent(updatedAt, forKey: .updated_at)
        }
        enum CodingKeys: String, CodingKey {
            case metric, exercise_id, start_value, target_value, target_date, status, note, achieved_at, user_id, updated_at
        }
    }

    func addGoal(_ goal: Goal) async throws {
        try await db.from("goals").insert(GoalFields(goal: goal, userId: userId)).execute()
    }

    func updateGoal(_ goal: Goal) async throws {
        try await db.from("goals").update(GoalFields(goal: goal, updatedAt: Date())).eq("id", value: goal.id).execute()
    }

    func deleteGoal(_ goal: Goal) async throws {
        try await db.from("goals").delete().eq("id", value: goal.id).execute()
    }

    /// Deletes a reading. One from Apple Health is hidden instead (deleted_at
    /// set, row kept), so the next import, which skips sample ids already
    /// saved, doesn't bring it back.
    func deleteMeasurement(_ m: BodyMeasurement) async throws {
        if m.source == HealthImport.source {
            struct Hide: Encodable { let deleted_at: Date }
            try await db.from("body_measurements").update(Hide(deleted_at: Date())).eq("id", value: m.id).execute()
        } else {
            try await db.from("body_measurements").delete().eq("id", value: m.id).execute()
        }
    }

    /// Saves Apple Health readings. A sample already imported is skipped, so
    /// importing again adds nothing. Returns how many rows were new.
    @discardableResult
    func importMeasurements(_ rows: [NewMeasurement]) async throws -> Int {
        var added = 0
        var start = 0
        while start < rows.count {
            let chunk = Array(rows[start..<min(start + 500, rows.count)])
            struct Id: Decodable { let id: UUID }
            let saved: [Id] = try await db.from("body_measurements")
                .upsert(chunk, onConflict: "user_id,source,source_sample_id", ignoreDuplicates: true)
                .select("id").execute().value
            added += saved.count
            start += 500
        }
        return added
    }
}
