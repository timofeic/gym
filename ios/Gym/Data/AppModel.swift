import Foundation
import GymCore

/// Everything the screens show, loaded from Supabase for the signed-in user.
@MainActor @Observable
final class AppModel {
    let store: GymStore
    let user: SignedInUser

    private(set) var exercises: [Exercise] = []
    private(set) var categories: [GymCore.Category] = []
    private(set) var recent: [Workout] = []
    private(set) var history: [Workout] = []
    private(set) var loaded = false
    private(set) var goals: [Goal] = []
    private(set) var measurements: [BodyMeasurement] = []
    /// Starts worked out straight from the database for goals saved without one
    /// (GoalMath.progress(for:derivedStart:)), so they match Claude whatever the history size.
    private(set) var derivedStarts: [UUID: Double] = [:]
    /// What the last Apple Health import did, in plain words.
    private(set) var healthStatus: String?
    private(set) var importingHealth = false
    @ObservationIgnored let health = HealthImporter()
    var error: String?
    /// Alert title for `error`. Expected refusals say what happened rather than
    /// "Something went wrong".
    var errorTitle = AppModel.faultTitle
    nonisolated static let faultTitle = "Something went wrong"

    var calendar = Stats.calendar()

    /// Posted when something outside the screens (a Siri shortcut) saved a workout.
    nonisolated static let dataChangedElsewhere = Notification.Name("gym.data-changed-elsewhere")
    @ObservationIgnored private var observer: (any NSObjectProtocol)?

    init(store: GymStore, user: SignedInUser) {
        self.store = store
        self.user = user
        observer = NotificationCenter.default.addObserver(forName: Self.dataChangedElsewhere, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.reload(.workouts) }
        }
    }

    isolated deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    var weekPerDay: [Stats.DayCount] { Stats.workoutsPerDay(history, now: Date(), calendar: calendar) }
    var weeklySets: [(category: String, sets: Int)] { Stats.weeklySets(history, now: Date(), calendar: calendar) }

    func loadAll() async {
        await attempt {
            async let ex = store.exercises()
            async let cats = store.categories()
            async let rec = store.recentWorkouts()
            async let all = store.allWorkouts()
            async let gs = store.goals()
            async let ms = store.measurements()
            let (e, c, r, h, g, m) = try await (ex, cats, rec, all, gs, ms)
            (exercises, categories) = (e, c)
            (recent, history) = (Library.relabel(r, using: e), Library.relabel(h, using: e))
            (goals, measurements) = (g, m)
            derivedStarts = try await loadDerivedStarts(g)
        }
        loaded = true
        if healthConnected { await importFromHealth() }
    }

    // MARK: Goals and body measurements

    func reloadGoals() async {
        await attempt {
            async let gs = store.goals()
            async let ms = store.measurements()
            (goals, measurements) = try await (gs, ms)
            derivedStarts = try await loadDerivedStarts(goals)
        }
    }

    /// For each goal saved without a start: the first reading on or after it
    /// was set, or for workouts per week the count in the 7 days before. Read
    /// only, one small query each, the same rule as the connector's.
    private func loadDerivedStarts(_ goals: [Goal]) async throws -> [UUID: Double] {
        var out: [UUID: Double] = [:]
        for g in goals where g.startValue == nil && g.metric != Metric.oneRepMax {
            if g.metric == Metric.workoutsPerWeek {
                out[g.id] = Double(try await store.workoutCount(after: g.startedAt.addingTimeInterval(-7 * 86_400), upTo: g.startedAt))
            } else if let first = try await store.firstMeasurement(kind: g.metric, since: g.startedAt) {
                out[g.id] = GoalMath.round1(first.value)
            }
        }
        return out
    }

    /// Everything goal progress uses: goals, readings, and the workouts and
    /// exercises 1RM and workouts-per-week progress come from. Goals and
    /// workouts change through Claude too, so the Goals tab calls this when
    /// it shows and when the app comes back to the front. Only reads: a goal
    /// saved without a start works it out from these every time
    /// (GoalMath.goalStart).
    func reloadForGoals() async {
        await attempt {
            async let gs = store.goals()
            async let ms = store.measurements()
            async let ex = store.exercises()
            async let rec = store.recentWorkouts()
            async let all = store.allWorkouts()
            let (g, m, e, r, h) = try await (gs, ms, ex, rec, all)
            (goals, measurements, exercises) = (g, m, e)
            (recent, history) = (Library.relabel(r, using: e), Library.relabel(h, using: e))
            derivedStarts = try await loadDerivedStarts(g)
        }
    }

    func deleteMeasurement(_ m: BodyMeasurement) async {
        await changeGoals { try await store.deleteMeasurement(m) }
    }

    /// Runs a change to goals, then reloads them. Returns false and sets `error` when it fails.
    @discardableResult
    func changeGoals(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            await reloadGoals()
            return true
        } catch {
            show(error)
            return false
        }
    }

    func progress(for goal: Goal, now: Date = Date()) -> GoalProgress {
        GoalMath.progress(for: goal, measurements: measurements, workouts: history, exercises: exercises, now: now, calendar: calendar, derivedStart: derivedStarts[goal.id])
    }

    func newGoalStart(for goal: Goal, now: Date = Date()) -> Double? {
        GoalMath.newGoalStart(for: goal, measurements: measurements, workouts: history, exercises: exercises, now: now, calendar: calendar)
    }

    func exerciseName(for goal: Goal) -> String? { GoalMath.exerciseName(for: goal, in: exercises) }

    func label(for goal: Goal) -> String { Metric.label(goal.metric, exerciseName: exerciseName(for: goal)) }

    /// The latest reading of each kind, newest kind first.
    var latestMeasurements: [BodyMeasurement] {
        var latest: [String: BodyMeasurement] = [:]
        for (kind, rows) in Dictionary(grouping: measurements, by: \.kind) {
            if let m = GoalMath.latestReading(rows) { latest[kind] = m }
        }
        let order = [Metric.weight, Metric.bodyFat]
        return latest.values.sorted {
            let a = order.firstIndex(of: $0.kind) ?? order.count, b = order.firstIndex(of: $1.kind) ?? order.count
            return a == b ? $0.kind < $1.kind : a < b
        }
    }

    var healthConnected: Bool { HealthImporter.isAvailable && health.isConnected(for: user.id) }

    /// Asks for read access to weight and body fat (first time only), then imports.
    func connectHealth() async {
        guard HealthImporter.isAvailable else {
            healthStatus = "Apple Health isn't available on this device."
            return
        }
        do {
            try await health.requestAccess(for: user.id)
        } catch {
            healthStatus = "Couldn't ask for Apple Health access: \(error.localizedDescription)"
            return
        }
        await importFromHealth(full: true)
    }

    func disconnectHealth() {
        health.disconnect(for: user.id)
        healthStatus = nil
    }

    /// Imports weight and body fat samples. Samples already imported are
    /// skipped (the database keys them on the HealthKit sample id).
    func importFromHealth(full: Bool = false) async {
        guard healthConnected, !importingHealth else { return }
        importingHealth = true
        defer { importingHealth = false }
        do {
            let started = Date()
            let readings = try await health.readings(for: user.id, full: full)
            let rows = HealthImport.rows(readings, userId: user.id)
            let added = try await store.importMeasurements(rows)
            health.markImported(readings, for: user.id, at: started)
            if readings.isEmpty {
                healthStatus = "No weight or body fat found in Apple Health. If you said no to access, turn it on in Settings > Health > Data Access & Devices > Gym."
            } else {
                healthStatus = added == 0 ? "Apple Health is up to date." : "Imported \(added) reading\(added == 1 ? "" : "s") from Apple Health."
            }
            if added > 0 { await reloadGoals() }
        } catch {
            healthStatus = "Couldn't import from Apple Health: \(error.localizedDescription)"
        }
    }

    func reload(_ kind: CoachMessage.DataKind) async {
        await attempt {
            switch kind {
            case .workouts:
                async let rec = store.recentWorkouts()
                async let all = store.allWorkouts()
                let (r, h) = try await (rec, all)
                (recent, history) = (Library.relabel(r, using: exercises), Library.relabel(h, using: exercises))
            case .exercises:
                exercises = try await store.exercises()
            case .categories:
                async let cats = store.categories()
                async let ex = store.exercises()
                (categories, exercises) = try await (cats, ex)
            }
        }
    }

    /// Runs a change, then reloads what it touched. Returns false and sets
    /// `error` when it fails.
    @discardableResult
    func change(_ kind: CoachMessage.DataKind, _ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            await reload(kind)
            if kind == .categories || kind == .exercises { await reload(.workouts) }
            // Resetting an edited copy moves its goals to the built-in.
            if kind == .exercises { await reloadGoals() }
            return true
        } catch {
            show(error)
            return false
        }
    }

    private func attempt(_ work: () async throws -> Void) async {
        do { try await work(); error = nil } catch { show(error) }
    }

    private func show(_ error: Error) {
        errorTitle = (error as? ExplainedError)?.title ?? Self.faultTitle
        self.error = error.localizedDescription
    }
}

/// An expected refusal, not a fault: shown under its own plain title.
protocol ExplainedError: LocalizedError {
    var title: String { get }
}
