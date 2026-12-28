import XCTest

/// Journeys H4 to H6 in the app: a bench 1RM goal worked out from the seeded
/// bench sets, then edit, mark achieved and delete. Runs against the local
/// database and sign-in service like GymUITests (reset it first, see
/// ios/README.md). Deletes the goal it makes.
final class GoalsUITests: XCTestCase {
    var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-resetSession"]
        app.launch()
        let signIn = app.buttons["signInDev"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 15), "Dev sign-in button should show")
        signIn.tap()
        XCTAssertTrue(app.navigationBars["Overview"].waitForExistence(timeout: 60), "Should land on Overview")
    }

    private func shot(_ name: String) {
        guard ProcessInfo.processInfo.environment["CAPTURE_SCREENS"] == "1" else { return }
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    private func value(_ id: String) -> String {
        let row = app.descendants(matching: .any)[id]
        XCTAssertTrue(row.waitForExistence(timeout: 5), "\(id) should show")
        return row.label + " " + (row.value as? String ?? "")
    }

    func testBenchOneRepMaxGoalFromLoggedSetsThenEditAchieveAndDelete() {
        app.tabBars.buttons["Goals"].tap()
        XCTAssertTrue(app.navigationBars["Goals"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["connectHealth"].exists || app.buttons["importHealth"].exists, "Apple Health section shows")

        // New goal: bench 1RM, 100 kg.
        app.buttons["newGoal"].tap()
        app.buttons["goalKind"].firstMatch.tap()
        app.buttons["Exercise 1RM"].firstMatch.tap()
        app.buttons["goalExercise"].firstMatch.tap()
        app.buttons["Bench Press"].firstMatch.tap()
        // Seeded: 3 × 8 at 60 kg yesterday, so about 76 kg.
        XCTAssertTrue(app.staticTexts["Starts from now: 76 kg"].waitForExistence(timeout: 5))
        let target = app.textFields["goalTargetField"]
        target.tap()
        target.typeText("100")
        shot("H-new-goal")
        app.buttons["saveGoal"].tap()

        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Bench Press 1RM (estimated)'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The goal should be listed")
        XCTAssertTrue(row.label.contains("76 kg"), row.label)
        XCTAssertTrue(row.label.contains("100 kg"), row.label)
        shot("H-goals-list")

        for _ in 0..<20 where !row.isHittable { usleep(250_000) } // the sheet is still closing
        row.tap()
        XCTAssertTrue(value("goalCurrent").contains("76 kg"))
        XCTAssertTrue(value("goalTarget").contains("100 kg"))
        XCTAssertTrue(app.descendants(matching: .any)["goalChart"].waitForExistence(timeout: 5), "Trend chart shows")
        XCTAssertTrue(app.descendants(matching: .any)["goalPace"].exists)
        shot("H-goal-detail")

        // Edit the target.
        XCTAssertTrue(app.buttons["editGoal"].appears(in: app))
        app.buttons["editGoal"].tap()
        let field = app.textFields["goalTargetField"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "110")
        app.buttons["saveGoal"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["goalProblem"].waitForExistence(timeout: 2), "Saving the edit should work")
        app.swipeDown() // back to the top, where the numbers are
        let newTarget = app.descendants(matching: .any)["goalTarget"]
        XCTAssertTrue(newTarget.waitForExistence(timeout: 5))
        XCTAssertTrue(value("goalTarget").contains("110 kg"), "The new target shows: \(value("goalTarget"))")

        // Mark achieved.
        let achieve = app.buttons["markAchieved"]
        XCTAssertTrue(achieve.appears(in: app))
        for _ in 0..<20 where !achieve.isHittable { usleep(250_000) }
        achieve.tap()
        XCTAssertTrue(app.buttons["markActive"].waitForExistence(timeout: 10), "Achieved goals can be made active again")
        app.swipeDown()
        let achieved = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Achieved'")).firstMatch
        XCTAssertTrue(achieved.waitForExistence(timeout: 5), "Shows as achieved")
        shot("H-goal-achieved")

        // Delete, after a confirm.
        XCTAssertTrue(app.buttons["deleteGoal"].appears(in: app))
        app.buttons["deleteGoal"].tap()
        let confirm = app.buttons.matching(identifier: "confirmDeleteGoal").firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Asks before deleting")
        confirm.tap()
        XCTAssertTrue(app.navigationBars["Goals"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Bench Press 1RM'")).firstMatch.waitForExistence(timeout: 3))
    }
}
