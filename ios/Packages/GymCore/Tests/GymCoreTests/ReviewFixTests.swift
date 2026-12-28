import Foundation
import Testing
@testable import GymCore

// Cases from the PR 14 review: exercise families in the one-active-goal rule,
// making an old goal active again, Health imports after access is granted late,
// number fields in the goal editor, and loading the newest measurements first.

@Suite("One active goal per metric, by exercise family")
struct GoalFamilyClashTests {
    let builtIn = Exercise(name: "Bench Press", isDefault: true)
    var copy: Exercise { Exercise(name: "Bench Press (paused)", userId: UUID(), parentExerciseId: builtIn.id) }

    @Test func aGoalOnTheBuiltInClashesWithTheEditedCopy() {
        let copy = self.copy
        let goals = [Goal(metric: Metric.oneRepMax, exerciseId: builtIn.id, targetValue: 100)]
        #expect(GoalMath.clash(metric: Metric.oneRepMax, exerciseId: copy.id, in: goals, exercises: [copy]) != nil)
    }

    @Test func aGoalOnTheCopyClashesWithTheBuiltIn() {
        let copy = self.copy
        let goals = [Goal(metric: Metric.oneRepMax, exerciseId: copy.id, targetValue: 100)]
        #expect(GoalMath.clash(metric: Metric.oneRepMax, exerciseId: builtIn.id, in: goals, exercises: [copy]) != nil)
    }

    @Test func otherExercisesDoNotClash() {
        let copy = self.copy
        let squat = Exercise(name: "Squat", isDefault: true)
        let goals = [Goal(metric: Metric.oneRepMax, exerciseId: builtIn.id, targetValue: 100)]
        #expect(GoalMath.clash(metric: Metric.oneRepMax, exerciseId: squat.id, in: goals, exercises: [copy, squat]) == nil)
    }

    @Test func makingAnOldGoalActiveAgainClashesWithTheNewerActiveOne() {
        let copy = self.copy
        let old = Goal(metric: Metric.oneRepMax, exerciseId: builtIn.id, targetValue: 90, status: .achieved)
        let newer = Goal(metric: Metric.oneRepMax, exerciseId: copy.id, targetValue: 110)
        #expect(GoalMath.reactivationClash(old, in: [old, newer], exercises: [copy]) == newer)
        let weightOld = Goal(metric: Metric.weight, targetValue: 85, status: .dropped)
        let weightNew = Goal(metric: Metric.weight, targetValue: 80)
        #expect(GoalMath.reactivationClash(weightOld, in: [weightOld, weightNew], exercises: []) == weightNew)
    }

    @Test func makingAGoalActiveAgainIsFineWhenNothingElseIsActive() {
        let old = Goal(metric: Metric.weight, targetValue: 85, status: .dropped)
        let other = Goal(metric: Metric.weight, targetValue: 80, status: .achieved)
        #expect(GoalMath.reactivationClash(old, in: [old, other], exercises: []) == nil)
    }
}

@Suite("Apple Health import window")
struct HealthImportWindowTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func everythingUntilSamplesHaveComeBack() {
        #expect(HealthImport.queryStart(lastImport: nil, full: false) == nil)
        #expect(HealthImport.queryStart(lastImport: now, full: true) == nil)
        #expect(HealthImport.queryStart(lastImport: now, full: false) == now.addingTimeInterval(-30 * 86_400))
    }

    @Test func onlyKindsThatReturnedSamplesCountAsImported() {
        // Access denied (or no data yet) looks like no samples: nothing is marked,
        // so the first import that does return samples reads the whole history.
        #expect(HealthImport.importedKinds([]).isEmpty)
        let readings = [HealthReading(sampleId: UUID(), kind: .bodyMass, value: 84, date: now)]
        #expect(HealthImport.importedKinds(readings) == [.bodyMass])
    }
}

@Suite("Goal editor numbers")
struct NumberTextTests {
    let us = Locale(identifier: "en_US"), de = Locale(identifier: "de_DE"), fr = Locale(identifier: "fr_FR")

    @Test func fillsWithoutThousandsSeparators() {
        #expect(NumberText.format(1000, locale: us) == "1000")
        #expect(NumberText.format(1000, locale: de) == "1000")
        #expect(NumberText.format(84.5, locale: us) == "84.5")
        #expect(NumberText.format(84.5, locale: de) == "84,5")
        #expect(NumberText.format(18.25, locale: us) == "18.25")
    }

    @Test func roundTripsInEveryLocale() {
        for locale in [us, de, fr] {
            for v in [1000.0, 84.5, 18.25, 3, 1234.5] {
                #expect(NumberText.parse(NumberText.format(v, locale: locale), locale: locale) == v)
            }
        }
    }

    @Test func parsesForTheLocale() {
        #expect(NumberText.parse("1,000", locale: us) == 1000)
        #expect(NumberText.parse("1,000.5", locale: us) == 1000.5)
        #expect(NumberText.parse("84.5", locale: us) == 84.5)
        #expect(NumberText.parse("84,5", locale: de) == 84.5)
        #expect(NumberText.parse("1.000", locale: de) == 1000)
        #expect(NumberText.parse("1.000,5", locale: de) == 1000.5)
        #expect(NumberText.parse("1\u{202F}000,5", locale: fr) == 1000.5)
        #expect(NumberText.parse(" 80 ", locale: us) == 80)
    }

    @Test func aDecimalMarkTypedTheOtherWayStillWorks() {
        // A hardware keyboard, or a phone set to another region.
        #expect(NumberText.parse("84,5", locale: us) == 84.5)
        #expect(NumberText.parse("84.5", locale: de) == 84.5)
    }

    @Test func rejectsWhatIsNotANumber() {
        #expect(NumberText.parse("", locale: us) == nil)
        #expect(NumberText.parse("abc", locale: us) == nil)
        #expect(NumberText.parse("1,2,3", locale: us) == nil)
    }
}

@Suite("Loading measurements newest first")
struct PagingTests {
    /// A fake server that returns at most `cap` rows per request, like PostgREST's max_rows.
    func server(_ rows: [Int], cap: Int) -> @Sendable (Int, Int) async throws -> [Int] {
        { from, to in Array(rows.dropFirst(from).prefix(min(to - from + 1, cap))) }
    }

    @Test func pagesPastTheRowCap() async throws {
        let rows = Array((0..<2500).reversed()) // newest first
        let got = try await Paging.collect(pageSize: 1000, maxRows: 10_000, fetch: server(rows, cap: 1000))
        #expect(got == rows)
    }

    @Test func stopsAtMaxRowsKeepingTheNewest() async throws {
        let rows = Array((0..<2500).reversed())
        let got = try await Paging.collect(pageSize: 1000, maxRows: 1500, fetch: server(rows, cap: 1000))
        #expect(got == Array(rows.prefix(1500)))
    }

    @Test func aServerCapSmallerThanThePageStillGetsEverything() async throws {
        let rows = Array((0..<1200).reversed())
        let got = try await Paging.collect(pageSize: 1000, maxRows: 10_000, fetch: server(rows, cap: 500))
        #expect(got == rows)
    }
}

@Suite("Goal badges and per-person Health state")
struct BadgeAndHealthKeyTests {
    @Test func aStoredAchievedIsToldApartFromTargetReached() {
        let reached = GoalProgress(start: 84, current: 79.8, target: 80, percent: 100, reached: true, trendPerWeek: nil,
                                   pace: .reached, projectedDate: nil, neededPerWeek: nil, points: [])
        let notYet = GoalProgress(start: 84, current: 82, target: 80, percent: 50, reached: false, trendPerWeek: nil,
                                  pace: .notEnoughData, projectedDate: nil, neededPerWeek: nil, points: [])
        #expect(GoalBadge(Goal(metric: Metric.weight, targetValue: 80), reached) == .targetReached)
        #expect(GoalBadge(Goal(metric: Metric.weight, targetValue: 80, status: .achieved), reached) == .achieved)
        #expect(GoalBadge(Goal(metric: Metric.weight, targetValue: 80), notYet) == .active)
        #expect(GoalBadge(Goal(metric: Metric.weight, targetValue: 80, status: .dropped), reached) == .dropped)
        #expect(GoalBadge.targetReached.title == "Target reached")
        #expect(GoalBadge.achieved.title == "Achieved")
    }

    @Test func healthStateIsKeptPerSignedInPerson() {
        let a = UUID(), b = UUID()
        for name in ["connected", "lastImport.bodyMass", "lastImport.bodyFatFraction"] {
            #expect(HealthImport.defaultsKey(name, userId: a) != HealthImport.defaultsKey(name, userId: b))
            #expect(HealthImport.defaultsKey(name, userId: a).hasSuffix(a.uuidString))
        }
        #expect(HealthImport.lastImportKey(.bodyMass, userId: a) == HealthImport.defaultsKey("lastImport.bodyMass", userId: a))
    }
}
