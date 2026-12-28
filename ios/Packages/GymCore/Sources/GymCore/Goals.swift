import Foundation

// Goals, body measurements and progress. The connector has the same rules in
// gym-app/lib/mcp/logic.ts (goalProgress and friends): keep the two in step,
// so the app and Claude show the same numbers.

public enum GoalStatus: String, Codable, Sendable, CaseIterable {
    case active, achieved, dropped
}

public struct Goal: Codable, Identifiable, Hashable, Sendable {
    public var id: UUID
    /// A body measurement kind (weight_kg, body_fat_pct, ...), exercise_1rm or workouts_per_week.
    public var metric: String
    public var exerciseId: UUID?
    public var startValue: Double?
    public var targetValue: Double
    /// YYYY-MM-DD, a day in the person's own time zone.
    public var targetDate: String?
    public var status: GoalStatus
    public var note: String?
    public var startedAt: Date
    public var achievedAt: Date?

    public init(id: UUID = UUID(), metric: String, exerciseId: UUID? = nil, startValue: Double? = nil, targetValue: Double,
                targetDate: String? = nil, status: GoalStatus = .active, note: String? = nil,
                startedAt: Date = Date(), achievedAt: Date? = nil) {
        self.id = id; self.metric = metric; self.exerciseId = exerciseId; self.startValue = startValue
        self.targetValue = targetValue; self.targetDate = targetDate; self.status = status; self.note = note
        self.startedAt = startedAt; self.achievedAt = achievedAt
    }

    enum CodingKeys: String, CodingKey {
        case id, metric, status, note
        case exerciseId = "exercise_id", startValue = "start_value", targetValue = "target_value"
        case targetDate = "target_date", startedAt = "started_at", achievedAt = "achieved_at"
    }
}

public struct BodyMeasurement: Codable, Identifiable, Hashable, Sendable {
    public var id: UUID
    public var kind: String
    public var value: Double
    public var measuredAt: Date
    public var source: String
    public var sourceSampleId: String?
    public var note: String?

    public init(id: UUID = UUID(), kind: String, value: Double, measuredAt: Date, source: String = "manual",
                sourceSampleId: String? = nil, note: String? = nil) {
        self.id = id; self.kind = kind; self.value = value; self.measuredAt = measuredAt
        self.source = source; self.sourceSampleId = sourceSampleId; self.note = note
    }

    enum CodingKeys: String, CodingKey {
        case id, kind, value, source, note
        case measuredAt = "measured_at", sourceSampleId = "source_sample_id"
    }

    public var sourceName: String { source == "apple_health" ? "Apple Health" : "Logged by hand" }
}

public enum Metric {
    public static let weight = "weight_kg"
    public static let bodyFat = "body_fat_pct"
    public static let waist = "waist_cm"
    public static let oneRepMax = "exercise_1rm"
    public static let workoutsPerWeek = "workouts_per_week"

    public static func label(_ metric: String, exerciseName: String? = nil) -> String {
        switch metric {
        case weight: return "Body weight"
        case bodyFat: return "Body fat"
        case waist: return "Waist"
        case oneRepMax: return "\(exerciseName ?? "Exercise") 1RM (estimated)"
        case workoutsPerWeek: return "Workouts per week"
        default:
            let words = metric.replacingOccurrences(of: "_", with: " ")
            return words.prefix(1).uppercased() + words.dropFirst()
        }
    }

    public static func unit(_ metric: String) -> String {
        if metric == weight || metric == oneRepMax || metric.hasSuffix("_kg") { return "kg" }
        if metric == bodyFat || metric.hasSuffix("_pct") { return "%" }
        if metric.hasSuffix("_cm") { return "cm" }
        return ""
    }

    /// "84.2 kg", "18.5%", "3 workouts".
    public static func format(_ value: Double, _ metric: String) -> String {
        let v = GoalMath.round1(value)
        let text = v.formatted(.number.precision(.fractionLength(0...1)).grouping(.never))
        let u = unit(metric)
        if u == "%" { return "\(text)%" }
        if metric == workoutsPerWeek { return "\(text) workout\(v == 1 ? "" : "s")" }
        return u.isEmpty ? text : "\(text) \(u)"
    }

    static let ranges: [String: (lo: Double, hi: Double, label: String, unit: String)] = [
        weight: (20, 400, "weight", "kg"),
        bodyFat: (2, 75, "body fat", "%"),
        waist: (30, 250, "waist", "cm"),
    ]

    public static func isPlausible(_ kind: String, _ value: Double) -> Bool {
        guard value.isFinite else { return false }
        if let r = ranges[kind] { return value >= r.lo && value <= r.hi }
        return value > 0 && value < 10000
    }

    /// Problems with a goal's start value: the target's range for the metric, except a weekly count may start at 0.
    public static func startProblems(_ metric: String, _ start: Double) -> [String] {
        guard start.isFinite else { return ["The start must be a number."] }
        switch metric {
        case oneRepMax:
            let maxKg = Limits.weight.upperBound
            return start >= 1 && start <= maxKg ? [] : ["A 1RM start must be between 1 and \(maxKg.formatted()) kg."]
        case workoutsPerWeek: return start >= 0 && start <= 14 ? [] : ["The start must be between 0 and 14 workouts."]
        default:
            if let r = ranges[metric] {
                return start >= r.lo && start <= r.hi ? [] : ["Start \(r.label) must be between \(r.lo.formatted()) and \(r.hi.formatted())\(r.unit == "%" ? "%" : " \(r.unit)")."]
            }
            return start > 0 && start < 10000 ? [] : ["The start must be more than 0."]
        }
    }

    /// Problems with a start the person typed in the goal editor. A start that is already saved and left as it is never
    /// blocks a save (it may be a count or estimate outside the range a new start must be in).
    public static func startProblems(_ metric: String, _ start: Double, savedStart: Double?) -> [String] {
        // The field shows two decimals.
        if let savedStart, abs(savedStart - start) < 0.005 { return [] }
        return startProblems(metric, start)
    }

    /// Problems in plain words; empty means fine. Same limits as set_goal.
    public static func targetProblems(_ metric: String, _ target: Double) -> [String] {
        guard target.isFinite else { return ["The target must be a number"] }
        switch metric {
        case oneRepMax:
            let maxKg = Limits.weight.upperBound
            return target > 0 && target <= maxKg ? [] : ["A 1RM target must be between 1 and \(maxKg.formatted()) kg."]
        case workoutsPerWeek: return target >= 1 && target <= 14 ? [] : ["Workouts per week must be between 1 and 14"]
        default:
            if let r = ranges[metric] {
                return target >= r.lo && target <= r.hi ? [] : ["Target \(r.label) must be between \(r.lo.formatted()) and \(r.hi.formatted())\(r.unit == "%" ? "%" : " \(r.unit)")"]
            }
            return target > 0 && target < 10000 ? [] : ["The target must be more than 0"]
        }
    }
}

public struct GoalPoint: Hashable, Sendable, Identifiable {
    public var date: Date
    public var value: Double
    /// The measurement's id where there is one, else made unique by `GoalMath.withUniqueIds`.
    public var sourceId: String?
    /// Unique per plotted point: two readings at the same moment must not share an identity in a chart.
    public var id: String { sourceId ?? "d\(date.timeIntervalSinceReferenceDate)" }
    public init(date: Date, value: Double, sourceId: String? = nil) { self.date = date; self.value = value; self.sourceId = sourceId }
}

public enum Pace: String, Sendable {
    case reached, onPace = "on_pace", behind, notMoving = "not_moving", notEnoughData = "not_enough_data", noData = "no_data"
}

public struct GoalProgress: Hashable, Sendable {
    public var start: Double?
    public var current: Double?
    public var target: Double
    public var percent: Int?
    public var reached: Bool
    /// Change per week over the last 4 weeks; nil without two readings at least 2 days apart.
    public var trendPerWeek: Double?
    public var pace: Pace
    /// When the trend reaches the target (YYYY-MM-DD), if it's heading there.
    public var projectedDate: String?
    /// Change per week still needed to make the target date.
    public var neededPerWeek: Double?
    public var points: [GoalPoint]
}

public enum GoalMath {
    static let day: TimeInterval = 86_400
    public static let trendDays = 28.0
    static let minTrendSpanDays = 2.0
    static let maxProjectionDays = 3650.0

    /// Epley: weight × (1 + reps / 30). A single is just the weight lifted.
    public static func estimatedOneRepMax(weight: Double, reps: Int) -> Double {
        reps <= 1 ? weight : weight * (1 + Double(reps) / 30)
    }

    /// Rounds half away from zero, like the connector.
    public static func round1(_ x: Double) -> Double { (x * 10).rounded() / 10 + 0 }
    static func round2(_ x: Double) -> Double { (x * 100).rounded() / 100 + 0 }

    /// The exercise and every version of it: a built-in and the person's
    /// edited copy log under different ids. `visible` is the person's library.
    public static func exerciseFamily(_ id: UUID, in visible: [Exercise]) -> [UUID] {
        let root = visible.first { $0.id == id }?.parentExerciseId ?? id
        var ids = [root]
        for e in visible where e.parentExerciseId == root && !ids.contains(e.id) { ids.append(e.id) }
        if !ids.contains(id) { ids.append(id) }
        return ids
    }

    /// Best estimated 1RM per local day, oldest first, dated at that day's best set.
    public static func oneRepMaxSeries(_ workouts: [Workout], exerciseIds: Set<UUID>, calendar cal: Calendar) -> [GoalPoint] {
        var best: [Date: GoalPoint] = [:]
        for w in workouts {
            for e in w.entries where exerciseIds.contains(e.exerciseId) && e.weight > 0 && e.reps >= 1 {
                let key = cal.startOfDay(for: w.date)
                let value = estimatedOneRepMax(weight: e.weight, reps: e.reps)
                if best[key].map({ value > $0.value }) ?? true { best[key] = GoalPoint(date: w.date, value: value) }
            }
        }
        return best.values.sorted { $0.date < $1.date }
    }

    /// Workouts per Sunday-start week, from the week of the first workout to
    /// last week (zeros included), then a final point at `now` counting the last 7 days.
    public static func workoutsPerWeekSeries(_ dates: [Date], now: Date, calendar cal: Calendar) -> [GoalPoint] {
        let times = dates.filter { $0 <= now }.sorted()
        guard let first = times.first else { return [] }
        let recent = times.filter { $0 > now.addingTimeInterval(-7 * day) }.count
        let thisWeek = Stats.weekInterval(containing: now, calendar: cal).start
        var week = Stats.weekInterval(containing: first, calendar: cal).start
        var points: [GoalPoint] = []
        while week < thisWeek {
            let next = cal.date(byAdding: .day, value: 7, to: week)!
            points.append(GoalPoint(date: week, value: Double(times.filter { $0 >= week && $0 < next }.count)))
            week = next
        }
        points.append(GoalPoint(date: now, value: Double(recent)))
        return points
    }

    /// Workouts in the 7 days up to `at`: a weekly goal's start, saved when it's set.
    public static func workoutsInWeek(_ dates: [Date], to at: Date) -> Int {
        dates.filter { $0 <= at && $0 > at.addingTimeInterval(-7 * day) }.count
    }

    /// The local day as YYYY-MM-DD.
    public static func isoDate(_ date: Date, calendar cal: Calendar) -> String {
        let c = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    /// Midnight at the start of a YYYY-MM-DD day in the calendar's time zone.
    public static func date(fromISO iso: String, calendar cal: Calendar) -> Date? {
        let p = iso.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return cal.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }

    static func slopePerDay(_ points: [GoalPoint]) -> Double {
        let xs = points.map { $0.date.timeIntervalSince1970 / day }
        let ys = points.map(\.value)
        let mx = xs.reduce(0, +) / Double(xs.count), my = ys.reduce(0, +) / Double(ys.count)
        var num = 0.0, den = 0.0
        for i in xs.indices {
            num += (xs[i] - mx) * (ys[i] - my)
            den += (xs[i] - mx) * (xs[i] - mx)
        }
        return den == 0 ? 0 : num / den
    }

    /// A goal's start: the one saved, else the first reading on or after the
    /// goal was set. Worked out on every read and never saved, so it follows
    /// edits, deletes, backdated logs and late Apple Health imports. Readings
    /// from before the goal never define where it started, or which way it's
    /// going. Nil until such a reading exists. Not for workouts per week: see
    /// `weeklyGoalStart`.
    public static func goalStart(_ startValue: Double?, startedAt: Date, points: [GoalPoint]) -> Double? {
        if let startValue { return startValue }
        return oldestFirst(points).first { $0.date >= startedAt }.map { round1($0.value) }
    }

    /// The latest reading: the newest moment, and at the same moment the highest id, as the connector picks it.
    public static func latestReading(_ readings: [BodyMeasurement]) -> BodyMeasurement? {
        readings.max { a, b in a.measuredAt != b.measuredAt ? a.measuredAt < b.measuredAt : a.id.uuidString < b.id.uuidString }
    }

    /// Oldest first, and readings at the same moment keep the order they came
    /// in. The connector's sort is stable too, so ties pick the same reading
    /// as the "latest" and as the "first" in the app and in Claude.
    static func oldestFirst(_ points: [GoalPoint]) -> [GoalPoint] {
        points.enumerated().sorted { a, b in
            a.element.date != b.element.date ? a.element.date < b.element.date : a.offset < b.offset
        }.map(\.element)
    }

    /// A workouts-per-week goal's start: the one saved (a new goal saves the
    /// last 7 days' count), else the count in the 7 days up to when it was
    /// set. Never from the weekly series, whose points sit on Sunday week starts.
    public static func weeklyGoalStart(_ startValue: Double?, startedAt: Date, workoutDates: [Date]) -> Double {
        startValue ?? Double(workoutsInWeek(workoutDates, to: startedAt))
    }

    /// What a new goal saves as its start: the last 7 days' count for workouts
    /// per week, else the latest reading, else nil.
    public static func newGoalStart(metric: String, points: [GoalPoint], workoutDates: [Date], now: Date) -> Double? {
        if metric == Metric.workoutsPerWeek { return Double(workoutsInWeek(workoutDates, to: now)) }
        return oldestFirst(points).last.map { round1($0.value) }
    }

    /// `newGoalStart` for a draft goal, from the app's data.
    public static func newGoalStart(for goal: Goal, measurements: [BodyMeasurement], workouts: [Workout],
                                    exercises: [Exercise], now: Date, calendar cal: Calendar) -> Double? {
        newGoalStart(metric: goal.metric,
                     points: series(for: goal, measurements: measurements, workouts: workouts, exercises: exercises, now: now, calendar: cal),
                     workoutDates: workouts.map(\.date), now: now)
    }

    /// "needs to drop 0.31 kg a week", "needs to rise 2.5 kg a week".
    public static func neededText(_ perWeek: Double, metric: String) -> String {
        let unit = Metric.unit(metric)
        let n = abs(perWeek).formatted(.number.precision(.fractionLength(0...2)).grouping(.never).locale(Locale(identifier: "en_US_POSIX")))
        return "needs to \(perWeek < 0 ? "drop" : "rise") \(n)\(unit == "%" ? " points" : unit.isEmpty ? "" : " \(unit)") a week"
    }

    /// One reading per local day (the day's last, so a chart ends on the
    /// current value), dated at the start of the day.
    public static func daily(_ points: [GoalPoint], calendar cal: Calendar) -> [GoalPoint] {
        var last: [Date: GoalPoint] = [:]
        for p in points {
            let key = cal.startOfDay(for: p.date)
            if last[key].map({ p.date >= $0.date }) ?? true { last[key] = p }
        }
        return last.map { GoalPoint(date: $0.key, value: $0.value.value, sourceId: $0.value.sourceId) }.sorted { $0.date < $1.date }
    }

    /// What a measurement chart plots: every reading when there are few (so
    /// two on one day both show, and the first isn't hidden), else one a day
    /// plus the start reading, the first on or after the goal was set. At most
    /// `maxPoints`, newest kept, but never without the start reading.
    public static func chartPoints(_ points: [GoalPoint], startedAt: Date? = nil, calendar cal: Calendar,
                                   plotAllUpTo limit: Int = 60, maxPoints: Int = 200) -> [GoalPoint] {
        let sorted = oldestFirst(points)
        var shown = sorted
        let firstIdx = startedAt.flatMap { at in sorted.firstIndex { $0.date >= at } }
        var start = firstIdx.map { sorted[$0] }
        if sorted.count > limit {
            shown = daily(sorted, calendar: cal)
            if let firstIdx {
                // The start day keeps its own first reading as well as its last, so the start isn't hidden by the day's last.
                let dayStart = cal.startOfDay(for: sorted[firstIdx].date)
                let lastIdx = sorted.lastIndex { cal.startOfDay(for: $0.date) == dayStart }!
                if lastIdx != firstIdx {
                    shown.removeAll { $0.date == dayStart }
                    shown += [sorted[firstIdx], sorted[lastIdx]]
                    shown = oldestFirst(shown)
                } else {
                    start = shown.first { $0.date == dayStart } // the day's only reading that counts, dated at the day's start
                }
            }
        }
        return withUniqueIds(trim(shown, to: maxPoints, keeping: start))
    }

    /// What a measurement's whole history plots: every reading when there are few, else one a day, and when that is
    /// still more than `maxPoints`, thinned evenly across the whole span. The first and last readings always stay, so
    /// the chart runs from the oldest reading to the newest instead of cutting off the old end.
    public static func historyPoints(_ points: [GoalPoint], calendar cal: Calendar,
                                     plotAllUpTo limit: Int = 60, maxPoints: Int = 200) -> [GoalPoint] {
        let sorted = oldestFirst(points)
        guard sorted.count > limit, let first = sorted.first, let last = sorted.last else { return withUniqueIds(sorted) }
        var shown = daily(sorted, calendar: cal)
        // The day's last reading stands for each day, except the first day, which keeps the very first reading.
        if let head = shown.first, cal.isDate(head.date, inSameDayAs: first.date) { shown[0] = first }
        shown[shown.count - 1] = last
        if maxPoints >= 2, shown.count > maxPoints {
            let n = shown.count
            shown = (0..<maxPoints).map { shown[Int((Double($0) * Double(n - 1) / Double(maxPoints - 1)).rounded())] }
        }
        return withUniqueIds(shown)
    }

    /// The newest `maxPoints`, plus the goal's start reading (the first on or after `startedAt`) when it would be cut off.
    public static func trimmed(_ points: [GoalPoint], to maxPoints: Int, keepingFrom startedAt: Date?) -> [GoalPoint] {
        let sorted = oldestFirst(points)
        return withUniqueIds(trim(sorted, to: maxPoints, keeping: startedAt.flatMap { at in sorted.first { $0.date >= at } }))
    }

    private static func trim(_ points: [GoalPoint], to maxPoints: Int, keeping start: GoalPoint?) -> [GoalPoint] {
        guard points.count > maxPoints, maxPoints > 0 else { return points }
        var kept = Array(points.suffix(maxPoints))
        if let start, !kept.contains(where: { $0.date == start.date && $0.value == start.value }) {
            kept.removeFirst()
            kept.insert(start, at: 0)
        }
        return kept
    }

    /// Gives every point an identity of its own: the measurement id where it has one, else the date and its place in the list.
    public static func withUniqueIds(_ points: [GoalPoint]) -> [GoalPoint] {
        var seen = Set<String>()
        return points.enumerated().map { i, p in
            var q = p
            if q.sourceId == nil || seen.contains(q.sourceId!) { q.sourceId = "\(p.date.timeIntervalSinceReferenceDate)#\(i)" }
            seen.insert(q.sourceId!)
            return q
        }
    }

    /// What a chart says to VoiceOver. With the goal's start: "Body weight: start 84.6 kg, now 84.6 kg, 2 readings".
    /// Without one (a history chart): first → latest.
    /// `readings` is how many readings there really are when the chart shows fewer than that (a thinned history).
    public static func chartDescription(_ points: [GoalPoint], metric: String, label: String, start: Double? = nil,
                                        readings: Int? = nil) -> String {
        guard let first = points.first, let last = points.last else { return "\(label): no readings" }
        let count = max(readings ?? points.count, points.count)
        let n = count == 1 ? "1 reading" : "\(count) readings"
        guard let start else { return "\(label): \(Metric.format(first.value, metric)) → \(Metric.format(last.value, metric)), \(n)" }
        return "\(label): start \(Metric.format(start, metric)), now \(Metric.format(last.value, metric)), \(n)"
    }

    /// How a chart's x axis is labelled: hours only when every reading is on one calendar day; dates and hours when
    /// the readings are on different days but close together (so two mornings never both read "8:00"); else dates. Never seconds.
    public enum AxisUnit: Sendable { case hours, datesAndHours, days }
    public static func axisUnit(_ points: [GoalPoint], calendar cal: Calendar) -> AxisUnit {
        guard let lo = points.map(\.date).min(), let hi = points.map(\.date).max() else { return .days }
        if cal.isDate(lo, inSameDayAs: hi) { return .hours }
        return hi.timeIntervalSince(lo) < 3 * day ? .datesAndHours : .days
    }

    /// Where a goal stands. The start is `goalStart`; with only readings
    /// from before the goal, it's the latest one (so 0% of the way). Weekly
    /// goals pass `weeklyGoalStart`. The trend is the
    /// least-squares slope over the last 4 weeks. On pace means the trend
    /// reaches the target by the end of its date.
    public static func progress(startValue: Double?, targetValue target: Double, targetDate: String?, startedAt: Date,
                                points input: [GoalPoint], now: Date, calendar cal: Calendar) -> GoalProgress {
        let points = oldestFirst(input)
        guard let last = points.last else {
            return GoalProgress(start: startValue.map(round1), current: nil, target: target, percent: nil, reached: false,
                                trendPerWeek: nil, pace: .noData, projectedDate: nil, neededPerWeek: nil, points: [])
        }
        let start = goalStart(startValue, startedAt: startedAt, points: points) ?? last.value
        let current = last.value
        let up = target >= start
        let reached = up ? current >= target : current <= target
        let percent = target == start
            ? (reached ? 100 : 0)
            : max(0, min(100, Int(((current - start) / (target - start) * 100).rounded())))

        let recent = points.filter { $0.date >= now.addingTimeInterval(-trendDays * day) }
        let span = recent.count >= 2 ? recent.last!.date.timeIntervalSince(recent.first!.date) / day : 0
        let slope: Double? = recent.count >= 2 && span >= minTrendSpanDays ? slopePerDay(recent) : nil

        var neededPerWeek: Double?
        var targetEnd: Date?
        if let targetDate, let startOfDay = date(fromISO: targetDate, calendar: cal) {
            targetEnd = cal.date(byAdding: .day, value: 1, to: startOfDay)
            let daysLeft = targetEnd!.timeIntervalSince(now) / day
            if !reached && daysLeft > 0 { neededPerWeek = round2((target - current) / daysLeft * 7) }
        }

        var pace: Pace
        var projected: String?
        if reached {
            pace = .reached
        } else if let slope {
            let toGo = target - current
            let days = slope == 0 || toGo * slope <= 0 ? Double.infinity : toGo / slope
            if days > maxProjectionDays {
                pace = .notMoving
            } else {
                let when = now.addingTimeInterval(days * day)
                projected = isoDate(when, calendar: cal)
                pace = targetEnd.map { when <= $0 ? .onPace : .behind } ?? .onPace
            }
        } else {
            pace = .notEnoughData
        }

        return GoalProgress(start: round1(start), current: round1(current), target: target, percent: percent, reached: reached,
                            trendPerWeek: slope.map { round2($0 * 7) }, pace: pace, projectedDate: projected,
                            neededPerWeek: neededPerWeek, points: points)
    }

    /// The metric's history for a goal, oldest first.
    public static func series(for goal: Goal, measurements: [BodyMeasurement], workouts: [Workout],
                              exercises: [Exercise], now: Date, calendar cal: Calendar) -> [GoalPoint] {
        switch goal.metric {
        case Metric.oneRepMax:
            guard let id = goal.exerciseId else { return [] }
            return oneRepMaxSeries(workouts, exerciseIds: Set(exerciseFamily(id, in: exercises)), calendar: cal)
        case Metric.workoutsPerWeek:
            let since = now.addingTimeInterval(-26 * 7 * day)
            return workoutsPerWeekSeries(workouts.map(\.date).filter { $0 >= since }, now: now, calendar: cal)
        default:
            // Readings at the same moment go by id, like the connector, so both pick the same latest and first.
            return measurements.filter { $0.kind == goal.metric }
                .sorted { $0.measuredAt != $1.measuredAt ? $0.measuredAt < $1.measuredAt : $0.id.uuidString < $1.id.uuidString }
                .map { GoalPoint(date: $0.measuredAt, value: $0.value, sourceId: $0.id.uuidString) }
        }
    }

    /// `derivedStart` is the start worked out straight from the database (the
    /// first reading on or after the goal, or the 7 days' workout count) for a
    /// goal saved without one, so a long history can't move it. Without it, the
    /// loaded readings and workouts are used.
    public static func progress(for goal: Goal, measurements: [BodyMeasurement], workouts: [Workout],
                                exercises: [Exercise], now: Date, calendar cal: Calendar, derivedStart: Double? = nil) -> GoalProgress {
        let saved = goal.startValue ?? derivedStart
        let start = goal.metric == Metric.workoutsPerWeek
            ? weeklyGoalStart(saved, startedAt: goal.startedAt, workoutDates: workouts.map(\.date))
            : saved
        return progress(startValue: start, targetValue: goal.targetValue, targetDate: goal.targetDate, startedAt: goal.startedAt,
                 points: series(for: goal, measurements: measurements, workouts: workouts, exercises: exercises, now: now, calendar: cal),
                 now: now, calendar: cal)
    }

    /// A goal whose target is reached shows as achieved, even before it's marked
    /// (for colours). The badge text tells the two apart: see `GoalBadge`.
    public static func shownStatus(_ goal: Goal, _ progress: GoalProgress) -> GoalStatus {
        goal.status == .active && progress.reached ? .achieved : goal.status
    }

    /// An active goal already set for this metric (and exercise). A built-in
    /// exercise and the person's edited copy are the same lift, so a goal on
    /// either counts. `exercises` is the person's library.
    public static func clash(metric: String, exerciseId: UUID?, in goals: [Goal], exercises: [Exercise], ignoring: UUID? = nil) -> Goal? {
        let family: Set<UUID>? = exerciseId.map { Set(exerciseFamily($0, in: exercises)) }
        return goals.first { g in
            guard g.status == .active, g.metric == metric, g.id != ignoring else { return false }
            guard let family else { return g.exerciseId == nil }
            return g.exerciseId.map(family.contains) ?? false
        }
    }

    /// The other active goal that stops this achieved or dropped goal being made active again.
    public static func reactivationClash(_ goal: Goal, in goals: [Goal], exercises: [Exercise]) -> Goal? {
        clash(metric: goal.metric, exerciseId: goal.exerciseId, in: goals, exercises: exercises, ignoring: goal.id)
    }

    /// The person's exercise names for the goal's exercise (their copy if they have one).
    public static func exerciseName(for goal: Goal, in visible: [Exercise]) -> String? {
        guard let id = goal.exerciseId else { return nil }
        let family = Set(exerciseFamily(id, in: visible))
        return visible.first { family.contains($0.id) }?.name
    }

    /// One line on pace, for the Goals screen.
    public static func paceText(_ p: GoalProgress, metric: String, targetDate: String?, status: GoalStatus) -> String {
        func perWeek(_ v: Double) -> String { neededText(v, metric: metric) }
        if status == .dropped { return "Dropped" }
        switch p.pace {
        case .reached: return status == .achieved ? "Achieved" : "Target reached"
        case .onPace:
            if let targetDate, let projected = p.projectedDate { return "On pace for \(targetDate) · projected \(projected)" }
            return "Projected \(p.projectedDate ?? "")"
        case .behind:
            let needed = p.neededPerWeek.map { " · \(perWeek($0))" } ?? ""
            return "Behind · projected \(p.projectedDate ?? "")\(needed)"
        case .notMoving:
            let needed = p.neededPerWeek.map { " · \(perWeek($0))" } ?? ""
            return "Not heading towards the target\(needed)"
        case .notEnoughData:
            let needed = p.neededPerWeek.map { " · \(perWeek($0))" } ?? ""
            return "Not enough readings for a trend yet\(needed)"
        case .noData:
            return metric == Metric.oneRepMax ? "Log this exercise to see progress"
                : metric == Metric.workoutsPerWeek ? "Log a workout to see progress"
                : [Metric.weight, Metric.bodyFat].contains(metric) ? "No readings yet: log one through Claude or import from Apple Health"
                : "No readings yet: log one through Claude"
        }
    }

    /// The list card's line: the pace, plus which way and how fast it's
    /// going (the detail screen shows the same as its trend line).
    public static func rowText(_ p: GoalProgress, metric: String, targetDate: String?, status: GoalStatus) -> String {
        let pace = paceText(p, metric: metric, targetDate: targetDate, status: status)
        guard status != .dropped, p.pace != .reached, let trend = trendText(p, metric: metric) else { return pace }
        return "\(pace) · \(trend.prefix(1).lowercased())\(trend.dropFirst().replacingOccurrences(of: " over 4 weeks", with: ""))"
    }

    public static func trendText(_ p: GoalProgress, metric: String) -> String? {
        guard let t = p.trendPerWeek else { return nil }
        if t == 0 { return "Flat over 4 weeks" }
        let unit = Metric.unit(metric)
        let n = abs(t).formatted(.number.precision(.fractionLength(0...2)))
        return "\(t > 0 ? "Up" : "Down") \(n)\(unit == "%" ? " points" : unit.isEmpty ? "" : " \(unit)") a week over 4 weeks"
    }
}

/// What a goal's badge says. A goal marked achieved is "Achieved"; an active
/// goal whose target is reached but not yet marked is "Target reached".
public enum GoalBadge: String, Sendable {
    case active, targetReached = "reached", achieved, dropped

    public init(_ goal: Goal, _ progress: GoalProgress) {
        switch goal.status {
        case .achieved: self = .achieved
        case .dropped: self = .dropped
        case .active: self = progress.reached ? .targetReached : .active
        }
    }

    public var title: String {
        switch self {
        case .active: "Active"
        case .targetReached: "Target reached"
        case .achieved: "Achieved"
        case .dropped: "Dropped"
        }
    }
}

// MARK: Apple Health

/// One sample read from HealthKit, before it becomes a measurement.
public struct HealthReading: Hashable, Sendable {
    public enum Kind: String, Sendable, CaseIterable { case bodyMass, bodyFatFraction }
    public var sampleId: UUID
    public var kind: Kind
    /// Kilograms for body mass; a fraction (0.185) for body fat, as HealthKit stores it.
    public var value: Double
    public var date: Date
    public init(sampleId: UUID, kind: Kind, value: Double, date: Date) {
        self.sampleId = sampleId; self.kind = kind; self.value = value; self.date = date
    }
}

/// A row for body_measurements, ready to upsert.
public struct NewMeasurement: Encodable, Hashable, Sendable {
    public var userId: UUID
    public var kind: String
    public var value: Double
    public var measuredAt: Date
    public var source: String
    public var sourceSampleId: String?

    enum CodingKeys: String, CodingKey {
        case kind, value, source
        case userId = "user_id", measuredAt = "measured_at", sourceSampleId = "source_sample_id"
    }
}

public enum HealthImport {
    public static let source = "apple_health"
    /// How far before the last import an incremental import looks, to catch late syncs.
    public static let lookback: TimeInterval = 30 * 86_400

    /// The UserDefaults key for one piece of import state (connected, each
    /// kind's last import), per signed-in person: signing in as someone else
    /// on the same phone starts from nothing and needs its own Connect.
    public static func defaultsKey(_ name: String, userId: UUID) -> String { "health.\(name).\(userId.uuidString)" }

    public static func lastImportKey(_ kind: HealthReading.Kind, userId: UUID) -> String {
        defaultsKey("lastImport.\(kind.rawValue)", userId: userId)
    }

    /// Where a read from HealthKit starts: everything when `full` or when this
    /// kind has never returned samples, otherwise a month before the last import.
    public static func queryStart(lastImport: Date?, full: Bool) -> Date? {
        guard !full, let lastImport else { return nil }
        return lastImport.addingTimeInterval(-lookback)
    }

    /// The kinds that returned samples. Only these count as imported:
    /// HealthKit reports denied read access as no samples, so a kind that
    /// came back empty is read in full again next time, and the first import
    /// after access is granted in Settings gets the whole history.
    public static func importedKinds(_ readings: [HealthReading]) -> Set<HealthReading.Kind> {
        Set(readings.map(\.kind))
    }

    /// Measurements keyed on the HealthKit sample id, so importing again adds
    /// nothing. Body fat becomes a percentage. Implausible readings are skipped.
    public static func rows(_ readings: [HealthReading], userId: UUID) -> [NewMeasurement] {
        var seen = Set<UUID>()
        var rows: [NewMeasurement] = []
        for r in readings where seen.insert(r.sampleId).inserted {
            let (kind, value): (String, Double) = switch r.kind {
            case .bodyMass: (Metric.weight, GoalMath.round2(r.value))
            case .bodyFatFraction: (Metric.bodyFat, GoalMath.round2(r.value * 100))
            }
            guard Metric.isPlausible(kind, value) else { continue }
            rows.append(NewMeasurement(userId: userId, kind: kind, value: value, measuredAt: r.date,
                                       source: source, sourceSampleId: r.sampleId.uuidString))
        }
        return rows
    }
}
