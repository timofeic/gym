import Foundation
import Testing
@testable import GymCore

// Same cases as gym-app/lib/mcp/goals.test.ts, so the app and Claude agree.

private let melbourne = Stats.calendar(TimeZone(identifier: "Australia/Melbourne")!)

private func day(_ iso: String, _ hour: Int = 8) -> Date {
    let p = iso.split(separator: "-").map { Int($0)! }
    return melbourne.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: hour))!
}

private func point(_ iso: String, _ value: Double) -> GoalPoint { GoalPoint(date: day(iso), value: value) }

@Suite("Estimated 1RM")
struct OneRepMaxTests {
    @Test func epley() {
        #expect(abs(GoalMath.estimatedOneRepMax(weight: 85, reps: 5) - 99.1667) < 0.001)
        #expect(GoalMath.estimatedOneRepMax(weight: 60, reps: 8) == 76)
    }

    @Test func aSingleIsTheWeightLifted() {
        #expect(GoalMath.estimatedOneRepMax(weight: 100, reps: 1) == 100)
    }

    @Test func bestSetOfEachDayInTheLocalTimeZone() {
        let bench = UUID(), copy = UUID(), squat = UUID()
        func w(_ date: Date, _ id: UUID, _ reps: Int, _ weight: Double) -> Workout {
            Workout(date: date, entries: [WorkoutEntry(exerciseId: id, name: "x", sets: 3, reps: reps, weight: weight)])
        }
        let workouts = [
            w(day("2026-12-01"), bench, 5, 85),       // 99.17
            w(day("2026-12-01", 9), bench, 1, 95),    // 95
            w(day("2026-12-04"), copy, 8, 60),        // 76, the person's edited copy
            w(day("2026-12-04", 23), bench, 3, 80),   // 88, still the 4th in Melbourne
            w(day("2026-12-05"), squat, 5, 140),      // another exercise
        ]
        let series = GoalMath.oneRepMaxSeries(workouts, exerciseIds: [bench, copy], calendar: melbourne)
        #expect(series.map { GoalMath.round1($0.value) } == [99.2, 88])
    }

    @Test func familyIncludesTheBuiltInAndTheEditedCopy() {
        let builtIn = Exercise(name: "Bench Press", isDefault: true)
        let copy = Exercise(name: "Bench Press", userId: UUID(), parentExerciseId: builtIn.id)
        let other = Exercise(name: "Squat", isDefault: true)
        #expect(GoalMath.exerciseFamily(builtIn.id, in: [copy, other]) == [builtIn.id, copy.id])
        #expect(GoalMath.exerciseFamily(copy.id, in: [copy, other]) == [builtIn.id, copy.id])
    }
}

@Suite("Metrics")
struct MetricTests {
    @Test func labelsAndUnits() {
        #expect(Metric.label("weight_kg") == "Body weight")
        #expect(Metric.label("body_fat_pct") == "Body fat")
        #expect(Metric.label("exercise_1rm", exerciseName: "Bench Press") == "Bench Press 1RM (estimated)")
        #expect(Metric.label("workouts_per_week") == "Workouts per week")
        #expect(Metric.label("resting_heart_rate") == "Resting heart rate")
        #expect(Metric.unit("weight_kg") == "kg")
        #expect(Metric.unit("exercise_1rm") == "kg")
        #expect(Metric.unit("body_fat_pct") == "%")
        #expect(Metric.unit("waist_cm") == "cm")
        #expect(Metric.unit("workouts_per_week") == "")
        #expect(Metric.format(84.25, "weight_kg") == "84.3 kg")
        #expect(Metric.format(18.5, "body_fat_pct") == "18.5%")
        #expect(Metric.format(3, "workouts_per_week") == "3 workouts")
    }

    @Test func targetsMustBeBelievable() {
        #expect(Metric.targetProblems("weight_kg", 80).isEmpty)
        #expect(Metric.targetProblems("weight_kg", 8000) == ["Target weight must be between 20 and 400 kg"])
        #expect(Metric.targetProblems("body_fat_pct", 0.1) == ["Target body fat must be between 2 and 75%"])
        #expect(Metric.targetProblems("exercise_1rm", 0) == ["A 1RM target must be between 1 and 500 kg."])
        #expect(Metric.targetProblems("exercise_1rm", 1000) == ["A 1RM target must be between 1 and 500 kg."])
        #expect(Metric.targetProblems("exercise_1rm", 500).isEmpty)
        #expect(Metric.targetProblems("workouts_per_week", 20) == ["Workouts per week must be between 1 and 14"])
    }

    @Test func startsFollowTheTargetRange() {
        #expect(Metric.startProblems("weight_kg", 84.6).isEmpty)
        #expect(Metric.startProblems("weight_kg", 5) == ["Start weight must be between 20 and 400 kg."])
        #expect(Metric.startProblems("body_fat_pct", 80) == ["Start body fat must be between 2 and 75%."])
        #expect(Metric.startProblems("exercise_1rm", 600) == ["A 1RM start must be between 1 and 500 kg."])
        #expect(Metric.startProblems("exercise_1rm", 0) == ["A 1RM start must be between 1 and 500 kg."])
        #expect(Metric.startProblems("workouts_per_week", 0).isEmpty)
    }

    @Test func oneActiveGoalPerMetric() {
        let bench = UUID()
        let goals = [
            Goal(metric: "weight_kg", targetValue: 80),
            Goal(metric: "exercise_1rm", exerciseId: bench, targetValue: 100),
            Goal(metric: "body_fat_pct", targetValue: 10, status: .dropped),
        ]
        #expect(GoalMath.clash(metric: "weight_kg", exerciseId: nil, in: goals, exercises: []) != nil)
        #expect(GoalMath.clash(metric: "exercise_1rm", exerciseId: bench, in: goals, exercises: []) != nil)
        #expect(GoalMath.clash(metric: "exercise_1rm", exerciseId: UUID(), in: goals, exercises: []) == nil)
        #expect(GoalMath.clash(metric: "body_fat_pct", exerciseId: nil, in: goals, exercises: []) == nil)
    }
}

@Suite("Workouts per week")
struct WorkoutsPerWeekTests {
    @Test func lastSevenDaysAndWeeklyCountsFromSunday() {
        let now = day("2026-12-17", 12) // a Thursday
        let dates = ["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-10", "2026-12-12", "2026-12-15", "2026-12-16"].map { day($0) }
        let series = GoalMath.workoutsPerWeekSeries(dates, now: now, calendar: melbourne)
        #expect(series.map(\.value) == [2, 3, 3])
        #expect(series[0].date == day("2026-11-29", 0))
        #expect(series[2].date == now)
    }
}

@Suite("Workouts per week goals")
struct WeeklyGoalTests {
    // Thursday 17 Dec, a goal set midweek. Week points are dated at their
    // Sunday, so they must never define the start.
    let set = day("2026-12-17", 12)
    let dates = ["2026-12-08", "2026-12-10", "2026-12-12", "2026-12-15", "2026-12-16"].map { day($0) }

    @Test func aNewGoalStartsFromTheWorkoutsInTheLastSevenDays() {
        #expect(GoalMath.workoutsInWeek(dates, to: set) == 3)
        #expect(GoalMath.newGoalStart(metric: "workouts_per_week", points: [], workoutDates: dates, now: set) == 3)
        #expect(GoalMath.newGoalStart(metric: "workouts_per_week", points: [], workoutDates: [], now: set) == 0)
    }

    @Test func otherGoalsStartFromTheLatestReadingOrNothing() {
        let pts = [point("2026-12-01", 88), point("2026-12-10", 87.25)]
        #expect(GoalMath.newGoalStart(metric: "weight_kg", points: pts, workoutDates: [], now: set) == 87.3)
        #expect(GoalMath.newGoalStart(metric: "weight_kg", points: [], workoutDates: [], now: set) == nil)
    }

    @Test func tiedTimestampsPickTheSameReadingEverywhere() {
        // Two readings at the same moment: the one that sorts last is "latest" for a new goal and for progress.
        let tie = day("2026-12-20")
        let pts = [GoalPoint(date: tie, value: 84.1), GoalPoint(date: tie, value: 83.7), point("2026-12-10", 88)]
        #expect(GoalMath.newGoalStart(metric: "weight_kg", points: pts, workoutDates: [], now: set) == 83.7)
        let p = GoalMath.progress(startValue: nil, targetValue: 80, targetDate: nil, startedAt: day("2026-12-19"), points: pts, now: set, calendar: melbourne)
        #expect(p.current == 83.7)
        #expect(p.start == 84.1) // the first of the tie, as the connector's stable sort gives
        // Same answer whichever way the input arrives.
        #expect(GoalMath.newGoalStart(metric: "weight_kg", points: pts.reversed(), workoutDates: [], now: set) == 84.1)
    }

    @Test func aDerivedStartFromTheDatabaseBeatsTheLoadedHistory() {
        let goal = Goal(metric: "weight_kg", targetValue: 80, startedAt: set)
        let loaded = [BodyMeasurement(kind: "weight_kg", value: 85, measuredAt: day("2026-12-26"))]
        let p = GoalMath.progress(for: goal, measurements: loaded, workouts: [], exercises: [], now: day("2026-12-28"), calendar: melbourne, derivedStart: 90)
        #expect(p.start == 90)
        var saved = goal; saved.startValue = 88
        #expect(GoalMath.progress(for: saved, measurements: loaded, workouts: [], exercises: [], now: day("2026-12-28"), calendar: melbourne, derivedStart: 90).start == 88)
        let weekly = Goal(metric: "workouts_per_week", targetValue: 4, startedAt: set)
        #expect(GoalMath.progress(for: weekly, measurements: [], workouts: [], exercises: [], now: day("2026-12-28"), calendar: melbourne, derivedStart: 2).start == 2)
    }

    @Test func aWeeklyGoalSavedWithoutAStartCountsTheSevenDaysToWhenItWasSet() {
        let now = day("2026-12-24", 12)
        let all = dates + ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23"].map { day($0) }
        let start = GoalMath.weeklyGoalStart(nil, startedAt: set, workoutDates: all)
        #expect(start == 3)
        #expect(GoalMath.weeklyGoalStart(2, startedAt: set, workoutDates: all) == 2)
        let p = GoalMath.progress(startValue: start, targetValue: 5, targetDate: nil, startedAt: set,
                                  points: GoalMath.workoutsPerWeekSeries(all, now: now, calendar: melbourne), now: now, calendar: melbourne)
        #expect(p.start == 3)
        #expect(p.current == 4)
        #expect(p.percent == 50)
        // progress(for:) does the same for a goal saved without a start.
        let goal = Goal(metric: "workouts_per_week", targetValue: 5, startedAt: set)
        let workouts = all.map { Workout(date: $0, entries: []) }
        let viaGoal = GoalMath.progress(for: goal, measurements: [], workouts: workouts, exercises: [], now: now, calendar: melbourne)
        #expect(viaGoal.start == 3)
        #expect(viaGoal.percent == 50)
    }
}

@Suite("Goal progress")
struct GoalProgressTests {
    let now = day("2026-12-28", 12)

    @Test func losingWeight() {
        let points = [point("2026-12-01", 88), point("2026-12-07", 87), point("2026-12-14", 86), point("2026-12-21", 85), point("2026-12-28", 84)]
        let p = GoalMath.progress(startValue: 88, targetValue: 80, targetDate: "2027-04-01", startedAt: day("2026-12-01"),
                                  points: points, now: now, calendar: melbourne)
        #expect(p.start == 88)
        #expect(p.current == 84)
        #expect(p.percent == 50)
        #expect(!p.reached)
        #expect(abs(p.trendPerWeek! + 1) < 0.05)
        #expect(p.pace == .onPace)
        #expect(p.projectedDate! >= "2027-01-24" && p.projectedDate! <= "2027-01-27")
        #expect(abs(p.neededPerWeek! - (-4 / (94.0 / 7))) < 0.05)
    }

    @Test func behindWhenTheTrendArrivesAfterTheDate() {
        let p = GoalMath.progress(startValue: 88, targetValue: 80, targetDate: "2027-01-31", startedAt: day("2026-12-01"),
                                  points: [point("2026-12-01", 88), point("2026-12-28", 87.5)], now: now, calendar: melbourne)
        #expect(p.pace == .behind)
        #expect(p.projectedDate! > "2027-01-31")
    }

    @Test func notMovingWhenTheTrendGoesTheWrongWay() {
        let p = GoalMath.progress(startValue: 84, targetValue: 80, targetDate: nil, startedAt: day("2026-12-10"),
                                  points: [point("2026-12-10", 84), point("2026-12-27", 85)], now: now, calendar: melbourne)
        #expect(p.pace == .notMoving)
        #expect(p.projectedDate == nil)
        #expect(p.percent == 0)
    }

    @Test func onlyTheLastFourWeeksCountForTheTrend() {
        let p = GoalMath.progress(startValue: 100, targetValue: 80, targetDate: nil, startedAt: day("2026-10-01"),
                                  points: [point("2026-10-01", 100), point("2026-12-14", 86), point("2026-12-28", 86)], now: now, calendar: melbourne)
        #expect(p.trendPerWeek == 0)
        #expect(p.pace == .notMoving)
    }

    @Test func notEnoughDataFromOneReading() {
        let p = GoalMath.progress(startValue: nil, targetValue: 10, targetDate: nil, startedAt: day("2026-12-20"),
                                  points: [point("2026-12-27", 18.5)], now: now, calendar: melbourne)
        #expect(p.start == 18.5)
        #expect(p.current == 18.5)
        #expect(p.trendPerWeek == nil)
        #expect(p.pace == .notEnoughData)
    }

    @Test func noData() {
        let p = GoalMath.progress(startValue: nil, targetValue: 10, targetDate: nil, startedAt: now, points: [], now: now, calendar: melbourne)
        #expect(p.current == nil)
        #expect(p.percent == nil)
        #expect(p.pace == .noData)
    }

    @Test func withNoStartGivenStartsFromTheFirstReadingOnOrAfterTheGoal() {
        let points = [point("2026-12-01", 90), point("2026-12-10", 88), point("2026-12-20", 86)]
        let p = GoalMath.progress(startValue: nil, targetValue: 80, targetDate: nil, startedAt: day("2026-12-12"),
                                  points: points, now: now, calendar: melbourne)
        #expect(p.start == 86)
        #expect(GoalMath.goalStart(nil, startedAt: day("2026-12-12"), points: points) == 86)
        #expect(GoalMath.goalStart(84, startedAt: day("2026-12-12"), points: points) == 84)
        #expect(GoalMath.goalStart(nil, startedAt: day("2026-12-21"), points: points) == nil)
    }

    @Test func aStartlessGoalsStartIsWorkedOutOnEveryReadSoItCorrectsItself() {
        let set = day("2026-12-12")
        let later = [point("2026-12-20", 86)]
        #expect(GoalMath.progress(startValue: nil, targetValue: 80, targetDate: nil, startedAt: set, points: later,
                                  now: now, calendar: melbourne).start == 86)
        let withEarlier = [point("2026-12-14", 87)] + later
        #expect(GoalMath.progress(startValue: nil, targetValue: 80, targetDate: nil, startedAt: set, points: withEarlier,
                                  now: now, calendar: melbourne).start == 87)
        #expect(GoalMath.goalStart(nil, startedAt: set, points: [point("2026-12-14", 86.5)] + later) == 86.5)
        #expect(GoalMath.goalStart(nil, startedAt: set, points: later) == 86)
    }

    @Test func aReadingImportedLaterTimedBeforeTheGoalNeverFlipsItsDirection() {
        let set = day("2026-12-28", 9)
        let points = [GoalPoint(date: day("2026-12-28", 7), value: 70), GoalPoint(date: day("2026-12-28", 10), value: 84.2),
                      GoalPoint(date: day("2026-12-28", 11), value: 83.9)]
        let p = GoalMath.progress(startValue: nil, targetValue: 80, targetDate: "2027-04-01", startedAt: set,
                                  points: points, now: now, calendar: melbourne)
        #expect(p.start == 84.2)
        #expect(p.current == 83.9)
        #expect(!p.reached)
        #expect(p.percent == 7)
        #expect(p.pace != .reached)
    }

    @Test func paceSaysWhichWayItNeedsToGo() {
        let p = GoalMath.progress(startValue: 84, targetValue: 80, targetDate: "2027-04-01", startedAt: day("2026-12-20"),
                                  points: [point("2026-12-27", 84)], now: now, calendar: melbourne)
        #expect(GoalMath.paceText(p, metric: "weight_kg", targetDate: "2027-04-01", status: .active).contains("needs to drop 0."))
        #expect(GoalMath.neededText(2.5, metric: "exercise_1rm") == "needs to rise 2.5 kg a week")
        #expect(GoalMath.neededText(-0.4, metric: "body_fat_pct") == "needs to drop 0.4 points a week")
    }

    @Test func measurementChartsShowOneReadingPerDay() {
        let points = [GoalPoint(date: day("2026-12-27", 7), value: 84.4), GoalPoint(date: day("2026-12-27", 21), value: 84.9),
                      GoalPoint(date: day("2026-12-28", 7), value: 84.1)]
        let daily = GoalMath.daily(points, calendar: melbourne)
        #expect(daily.map(\.value) == [84.9, 84.1]) // the day's last reading, so the chart ends on the current value
        #expect(daily.map(\.date) == [day("2026-12-27", 0), day("2026-12-28", 0)])
    }

    @Test func fewReadingsAllShowAndTheStartStaysVisible() {
        let a = GoalPoint(date: day("2026-12-27", 7), value: 83.9), b = GoalPoint(date: day("2026-12-27", 21), value: 84.6)
        let few = GoalMath.chartPoints([b, a], startedAt: day("2026-12-27", 0), calendar: melbourne)
        #expect(few.map(\.value) == [83.9, 84.6])
        #expect(GoalMath.chartDescription(few, metric: "weight_kg", label: "Body weight") == "Body weight: 83.9 kg → 84.6 kg, 2 readings")
        #expect(GoalMath.chartDescription(few, metric: "weight_kg", label: "Body weight", start: 83.9) == "Body weight: start 83.9 kg, now 84.6 kg, 2 readings")
        // A long history is one a day, but the goal's start day keeps its first reading.
        let many = (1...70).map { GoalPoint(date: day("2026-10-\(String(format: "%02d", min($0, 28)))", $0 % 24), value: 90 - Double($0) * 0.01) }
            + [a, b]
        let shown = GoalMath.chartPoints(many, startedAt: day("2026-12-27", 0), calendar: melbourne)
        #expect(shown.contains { $0.value == 83.9 } && shown.contains { $0.value == 84.6 })
        #expect(shown.map(\.date) == shown.map(\.date).sorted())
    }

    private func longHistory(days n: Int, from first: String) -> [GoalPoint] {
        let start = day(first, 8)
        return (0..<n).map { GoalPoint(date: melbourne.date(byAdding: .day, value: $0, to: start)!, value: 90 - Double($0) * 0.05) }
    }

    @Test func theStartReadingIsNotPlottedTwice() {
        // One reading on the start day, so it is both the day's first and last.
        let history = longHistory(days: 90, from: "2026-10-01")
        let startedAt = history[40].date.addingTimeInterval(-3600)
        let shown = GoalMath.chartPoints(history, startedAt: startedAt, calendar: melbourne)
        #expect(shown.count == 90)
        #expect(shown.filter { melbourne.isDate($0.date, inSameDayAs: history[40].date) }.count == 1)
        #expect(Set(shown.map(\.id)).count == shown.count)
        // Two on the start day: both show, neither twice.
        var two = history
        two.append(GoalPoint(date: history[40].date.addingTimeInterval(3 * 3600), value: 87.5))
        let withTwo = GoalMath.chartPoints(two, startedAt: startedAt, calendar: melbourne)
        #expect(withTwo.count == 91)
        #expect(Set(withTwo.map(\.id)).count == withTwo.count)
    }

    @Test func readingsAtTheSameMomentHaveTheirOwnIdentity() {
        let at = day("2026-12-27", 9)
        let a = GoalPoint(date: at, value: 84.6, sourceId: "A"), b = GoalPoint(date: at, value: 84.6, sourceId: "B")
        #expect(GoalMath.chartPoints([a, b], calendar: melbourne).map(\.id) == ["A", "B"])
        // No measurement ids: still distinct.
        let bare = GoalMath.chartPoints([GoalPoint(date: at, value: 84.6), GoalPoint(date: at, value: 84.6)], calendar: melbourne)
        #expect(Set(bare.map(\.id)).count == 2)
    }

    @Test func aLongGoalKeepsItsStartWhenTheChartIsTrimmed() {
        let history = longHistory(days: 320, from: "2026-02-01")
        let startedAt = history[0].date.addingTimeInterval(-60)
        let shown = GoalMath.chartPoints(history, startedAt: startedAt, calendar: melbourne)
        #expect(shown.count == 200)
        #expect(shown.first?.value == history[0].value)
        #expect(shown.last?.value == history.last?.value)
        #expect(shown.map(\.date) == shown.map(\.date).sorted())
        let plain = GoalMath.trimmed(history, to: 200, keepingFrom: startedAt)
        #expect(plain.count == 200 && plain.first?.value == history[0].value && plain.last?.value == history.last?.value)
    }

    @Test func readingsAtTheSameMomentPickTheSameLatestAsTheConnector() {
        let at = day("2026-12-27", 9)
        let lo = UUID(uuidString: "00000000-0000-4000-8000-0000000000A1")!, hi = UUID(uuidString: "00000000-0000-4000-8000-0000000000B2")!
        let goal = Goal(metric: "weight_kg", targetValue: 80)
        let rows = [BodyMeasurement(id: hi, kind: "weight_kg", value: 91, measuredAt: at), BodyMeasurement(id: lo, kind: "weight_kg", value: 90, measuredAt: at)]
        let series = GoalMath.series(for: goal, measurements: rows, workouts: [], exercises: [], now: now, calendar: melbourne)
        #expect(series.map(\.value) == [90, 91]) // by id, whatever order they arrived in: the latest is the highest id
    }

    @Test func axisLabelsAreHoursOnOneDayAndDatesOtherwise() {
        let sameDay = [GoalPoint(date: day("2026-12-27", 7), value: 84), GoalPoint(date: day("2026-12-27", 21), value: 85)]
        #expect(GoalMath.axisUnit(sameDay, calendar: melbourne) == .hours)
        #expect(GoalMath.axisUnit(sameDay + [GoalPoint(date: day("2027-01-05", 7), value: 84)], calendar: melbourne) == .days)
    }

    @Test func twoMorningsNeverBothReadEightOClock() {
        // Yesterday 8:00 and today 8:00 are under 1.5 days apart but on different days: hours alone would repeat.
        let two = [GoalPoint(date: day("2026-12-27", 8), value: 84), GoalPoint(date: day("2026-12-28", 8), value: 85)]
        #expect(GoalMath.axisUnit(two, calendar: melbourne) == .datesAndHours)
        // Just past midnight is still a different day, however short the gap.
        let overMidnight = [GoalPoint(date: day("2026-12-27", 23), value: 84), GoalPoint(date: day("2026-12-28", 1), value: 85)]
        #expect(GoalMath.axisUnit(overMidnight, calendar: melbourne) == .datesAndHours)
        #expect(GoalMath.axisUnit([], calendar: melbourne) == .days)
    }

    @Test func aLongHistoryPlotsItsWholeSpanFromFirstToLatestReading() {
        let history = longHistory(days: 320, from: "2026-02-01")
        let shown = GoalMath.historyPoints(history, calendar: melbourne)
        #expect(shown.count <= 200 && shown.count > 100)
        #expect(shown.first?.date == history.first?.date && shown.first?.value == history.first?.value)
        #expect(shown.last?.date == history.last?.date && shown.last?.value == history.last?.value)
        #expect(shown.map(\.date) == shown.map(\.date).sorted())
        #expect(Set(shown.map(\.id)).count == shown.count)
        // Spread across the span, not just the newest end.
        #expect(shown.contains { $0.date < day("2026-04-01") } && shown.contains { $0.date > day("2026-11-01") })
        let text = GoalMath.chartDescription(shown, metric: "weight_kg", label: "Body weight", readings: history.count)
        #expect(text == "Body weight: \(Metric.format(history.first!.value, "weight_kg")) → \(Metric.format(history.last!.value, "weight_kg")), 320 readings")
        // Few readings all show.
        #expect(GoalMath.historyPoints(Array(history.prefix(5)), calendar: melbourne).count == 5)
    }

    @Test func theLatestReadingAtASharedMomentIsTheHighestId() {
        let at = day("2026-12-27", 9)
        let lo = UUID(uuidString: "00000000-0000-4000-8000-0000000000A1")!, hi = UUID(uuidString: "00000000-0000-4000-8000-0000000000B2")!
        let rows = [BodyMeasurement(id: hi, kind: "weight_kg", value: 91, measuredAt: at), BodyMeasurement(id: lo, kind: "weight_kg", value: 90, measuredAt: at)]
        #expect(GoalMath.latestReading(rows)?.id == hi)
        #expect(GoalMath.latestReading(rows.reversed())?.id == hi)
        #expect(GoalMath.latestReading([]) == nil)
    }

    @Test func aSavedStartLeftAloneNeverBlocksASave() {
        // A start saved automatically can sit outside the range a typed start must be in.
        #expect(!Metric.startProblems("workouts_per_week", 20).isEmpty)
        #expect(Metric.startProblems("workouts_per_week", 20, savedStart: 20).isEmpty)
        #expect(Metric.startProblems("exercise_1rm", 520.004, savedStart: 520).isEmpty)
        // Changing it is checked again.
        #expect(!Metric.startProblems("workouts_per_week", 21, savedStart: 20).isEmpty)
        #expect(!Metric.startProblems("workouts_per_week", 20, savedStart: nil).isEmpty)
    }

    @Test func noReadingsHintAtAppleHealthOnlyForWeightAndBodyFat() {
        let p = GoalMath.progress(startValue: nil, targetValue: 10, targetDate: nil, startedAt: now, points: [], now: now, calendar: melbourne)
        #expect(GoalMath.paceText(p, metric: "weight_kg", targetDate: nil, status: .active).contains("Apple Health"))
        #expect(GoalMath.paceText(p, metric: "body_fat_pct", targetDate: nil, status: .active).contains("Apple Health"))
        #expect(!GoalMath.paceText(p, metric: "steps", targetDate: nil, status: .active).contains("Apple Health"))
        #expect(!GoalMath.paceText(p, metric: "waist_cm", targetDate: nil, status: .active).contains("Apple Health"))
    }

    @Test func reachingAnIncreaseTarget() {
        let p = GoalMath.progress(startValue: 92.5, targetValue: 100, targetDate: "2027-06-30", startedAt: day("2026-12-01"),
                                  points: [point("2026-12-01", 92.5), point("2026-12-28", 101.3)], now: now, calendar: melbourne)
        #expect(p.reached)
        #expect(p.percent == 100)
        #expect(p.pace == .reached)
    }

    @Test func roundsToOneDecimal() {
        let p = GoalMath.progress(startValue: 92.5, targetValue: 100, targetDate: nil, startedAt: day("2026-12-01"),
                                  points: [GoalPoint(date: day("2026-12-28"), value: GoalMath.estimatedOneRepMax(weight: 85, reps: 5))],
                                  now: now, calendar: melbourne)
        #expect(p.current == 99.2)
        #expect(p.percent == 89)
    }

    @Test func onlyAnAchievedGoalSaysAchieved() {
        let reached = GoalMath.progress(startValue: 84, targetValue: 80, targetDate: "2027-04-01", startedAt: day("2026-12-01"),
                                        points: [point("2026-12-27", 79.8)], now: now, calendar: melbourne)
        #expect(GoalMath.paceText(reached, metric: "weight_kg", targetDate: "2027-04-01", status: .achieved) == "Achieved")
        #expect(GoalMath.paceText(reached, metric: "weight_kg", targetDate: "2027-04-01", status: .active) == "Target reached")
        #expect(GoalMath.paceText(reached, metric: "weight_kg", targetDate: "2027-04-01", status: .dropped) == "Dropped")
        let behind = GoalMath.progress(startValue: 88, targetValue: 80, targetDate: "2027-01-31", startedAt: day("2026-12-01"),
                                       points: [point("2026-12-01", 88), point("2026-12-28", 87.5)], now: now, calendar: melbourne)
        #expect(GoalMath.paceText(behind, metric: "weight_kg", targetDate: "2027-01-31", status: .dropped) == "Dropped")
        #expect(GoalMath.rowText(behind, metric: "weight_kg", targetDate: "2027-01-31", status: .dropped) == "Dropped")
    }

    @Test func theListCardSaysWhichWayAndHowFast() {
        let points = [point("2026-12-01", 88), point("2026-12-07", 87), point("2026-12-14", 86), point("2026-12-21", 85), point("2026-12-28", 84)]
        let p = GoalMath.progress(startValue: 88, targetValue: 80, targetDate: "2027-04-01", startedAt: day("2026-12-01"),
                                  points: points, now: now, calendar: melbourne)
        let text = GoalMath.rowText(p, metric: "weight_kg", targetDate: "2027-04-01", status: .active)
        #expect(text.hasPrefix("On pace for 2027-04-01 · projected 2027-01-2"))
        #expect(text.contains(" · down 1") && text.hasSuffix(" kg a week"))
    }

    @Test func aReachedGoalShowsAsAchieved() {
        let goal = Goal(metric: "weight_kg", startValue: 84, targetValue: 80)
        let reached = GoalMath.progress(startValue: 84, targetValue: 80, targetDate: nil, startedAt: day("2026-12-01"),
                                        points: [point("2026-12-27", 79.8)], now: now, calendar: melbourne)
        #expect(GoalMath.shownStatus(goal, reached) == .achieved)
        var dropped = goal; dropped.status = .dropped
        #expect(GoalMath.shownStatus(dropped, reached) == .dropped)
    }
}

@Suite("Apple Health import")
struct HealthImportTests {
    @Test func samplesBecomeMeasurementsKeyedOnTheirId() {
        let id1 = UUID(), id2 = UUID()
        let readings = [
            HealthReading(sampleId: id1, kind: .bodyMass, value: 84.237, date: day("2026-12-27")),
            HealthReading(sampleId: id2, kind: .bodyFatFraction, value: 0.185, date: day("2026-12-27")),
            HealthReading(sampleId: id1, kind: .bodyMass, value: 84.237, date: day("2026-12-27")), // same sample twice
        ]
        let rows = HealthImport.rows(readings, userId: me)
        #expect(rows.count == 2)
        #expect(rows[0].kind == "weight_kg" && rows[0].value == 84.24 && rows[0].source == "apple_health")
        #expect(rows[0].sourceSampleId == id1.uuidString)
        #expect(rows[1].kind == "body_fat_pct" && rows[1].value == 18.5)
        #expect(rows.allSatisfy { $0.userId == me })
    }

    @Test func implausibleReadingsAreSkipped() {
        let rows = HealthImport.rows([
            HealthReading(sampleId: UUID(), kind: .bodyMass, value: 0, date: Date()),
            HealthReading(sampleId: UUID(), kind: .bodyFatFraction, value: 0.9, date: Date()),
        ], userId: me)
        #expect(rows.isEmpty)
    }
}
