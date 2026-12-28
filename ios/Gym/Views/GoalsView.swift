import Charts
import GymCore
import SwiftUI

/// Goals and body measurements. Most goals and readings come in through
/// Claude; this screen is for seeing how they're going, plus Apple Health.
struct GoalsView: View {
    @Environment(AppModel.self) private var model
    @State private var editing: GoalEditor.Mode?

    private var sortedGoals: [Goal] {
        let order: [GoalStatus] = [.active, .achieved, .dropped]
        return model.goals.sorted {
            let a = order.firstIndex(of: $0.status)!, b = order.firstIndex(of: $1.status)!
            return a == b ? $0.startedAt < $1.startedAt : a < b
        }
    }

    var body: some View {
        List {
            Section {
                if model.goals.isEmpty {
                    Text("No goals yet. Tap + or ask Claude, eg \u{201C}set a goal to bench 100 kg by June\u{201D}.")
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("noGoals")
                }
                ForEach(sortedGoals) { goal in
                    NavigationLink(value: goal.id) { GoalRow(goal: goal, progress: model.progress(for: goal)) }
                        .accessibilityIdentifier("goalRow")
                }
            }

            Section {
                if model.latestMeasurements.isEmpty {
                    Text("No body measurements yet. Tell Claude (\u{201C}I weighed 84.2 this morning\u{201D}) or import from Apple Health.")
                        .foregroundStyle(.secondary)
                }
                ForEach(model.latestMeasurements) { m in
                    NavigationLink { MeasurementHistoryView(kind: m.kind) } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Metric.label(m.kind))
                                Text("\(m.measuredAt.formatted(date: .abbreviated, time: .omitted)) · \(m.sourceName)")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(Metric.format(m.value, m.kind)).font(.body.monospacedDigit().weight(.semibold))
                        }
                    }
                    .accessibilityIdentifier("measurement-\(m.kind)")
                }
            } header: { Text("Body") }

            HealthSection()
        }
        .navigationTitle("Goals")
        .navigationDestination(for: UUID.self) { GoalDetailView(goalId: $0) }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { editing = .new } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add goal")
                    .accessibilityIdentifier("newGoal")
            }
        }
        .refreshable {
            await model.reloadForGoals()
            await model.importFromHealth()
        }
        .reloadsGoals()
        .sheet(item: $editing) { GoalEditor(mode: $0) }
    }
}

/// Goals, readings and workouts change through Claude too: reload everything
/// progress uses when the screen shows (switching back to the Goals tab
/// included, on the list or a goal) and when the app comes back to the front.
private struct ReloadsGoals: ViewModifier {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onAppear { Task { await model.reloadForGoals() } }
            .onChange(of: scenePhase) { old, new in
                if new == .active && old != .active {
                    Task {
                        await model.reloadForGoals()
                        await model.importFromHealth()
                    }
                }
            }
    }
}

private extension View {
    func reloadsGoals() -> some View { modifier(ReloadsGoals()) }
}

private struct HealthSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Section {
            if !HealthImporter.isAvailable {
                Text("Apple Health isn't available on this device.").foregroundStyle(.secondary)
            } else if model.healthConnected {
                Button {
                    Task { await model.importFromHealth(full: true) }
                } label: {
                    HStack {
                        Label("Import from Apple Health", systemImage: "heart.text.square")
                        if model.importingHealth { Spacer(); ProgressView() }
                    }
                }
                .disabled(model.importingHealth)
                .accessibilityIdentifier("importHealth")
            } else {
                Button {
                    Task { await model.connectHealth() }
                } label: { Label("Connect Apple Health", systemImage: "heart.text.square") }
                    .accessibilityIdentifier("connectHealth")
            }
            if let status = model.healthStatus {
                Text(status).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("healthStatus")
            }
        } header: {
            Text("Apple Health")
        } footer: {
            Text("Gym reads your weight and body fat (eg from a smart scale) and never writes to Health. New readings come in when you open the app.")
        }
    }
}

struct GoalRow: View {
    @Environment(AppModel.self) private var model
    let goal: Goal
    let progress: GoalProgress

    var body: some View {
        let status = GoalMath.shownStatus(goal, progress)
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(model.label(for: goal)).font(.headline)
                Spacer()
                StatusBadge(badge: GoalBadge(goal, progress))
            }
            if let current = progress.current {
                Text("\(Metric.format(progress.start ?? current, goal.metric)) → \(Metric.format(current, goal.metric)) of \(Metric.format(goal.targetValue, goal.metric))")
                    .font(.subheadline.monospacedDigit())
                ProgressView(value: Double(progress.percent ?? 0), total: 100)
                    .tint(status == .achieved ? .green : .accentColor)
                    .accessibilityLabel("\(progress.percent ?? 0)% of the way")
            } else {
                Text("Target \(Metric.format(goal.targetValue, goal.metric))").font(.subheadline)
            }
            HStack {
                if let percent = progress.percent { Text("\(percent)%").monospacedDigit() }
                Text(GoalMath.rowText(progress, metric: goal.metric, targetDate: goal.targetDate, status: goal.status))
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }
}

/// "Achieved" for a goal marked achieved; "Target reached" (outlined) for an
/// active goal that has got there but isn't marked yet.
struct StatusBadge: View {
    let badge: GoalBadge
    var body: some View {
        let color: Color = switch badge {
        case .active: .blue
        case .targetReached, .achieved: .green
        case .dropped: .gray
        }
        Text(badge.title).font(.caption2.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(badge == .targetReached ? Color.clear : color.opacity(0.18), in: Capsule())
            .overlay { if badge == .targetReached { Capsule().strokeBorder(color, lineWidth: 1) } }
            .foregroundStyle(color)
            .accessibilityIdentifier("status-\(badge.rawValue)")
    }
}

struct GoalDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let goalId: UUID
    @State private var editing: GoalEditor.Mode?
    @State private var confirmDelete = false

    var body: some View {
        if let goal = model.goals.first(where: { $0.id == goalId }) {
            content(goal)
        } else {
            ContentUnavailableView("Goal deleted", systemImage: "target")
        }
    }

    private func content(_ goal: Goal) -> some View {
        let p = model.progress(for: goal)
        let shown = chartPoints(goal, p)
        return List {
            Section {
                LabeledContent("Status") { StatusBadge(badge: GoalBadge(goal, p)) }
                LabeledContent("Start", value: p.start.map { Metric.format($0, goal.metric) } ?? "–")
                    .accessibilityIdentifier("goalStart")
                LabeledContent("Current", value: p.current.map { Metric.format($0, goal.metric) } ?? "–")
                    .accessibilityIdentifier("goalCurrent")
                LabeledContent("Target", value: Metric.format(goal.targetValue, goal.metric))
                    .accessibilityIdentifier("goalTarget")
                LabeledContent("Target date", value: goal.targetDate ?? "None")
                    .accessibilityIdentifier("goalTargetDate")
                if let percent = p.percent {
                    LabeledContent("Of the way", value: "\(percent)%").accessibilityIdentifier("goalPercent")
                }
            }
            Section("Trend") {
                if shown.isEmpty {
                    Text("Nothing to chart yet.").foregroundStyle(.secondary)
                } else {
                    let unit = GoalMath.axisUnit(shown, calendar: model.calendar)
                    let label = Metric.label(goal.metric)
                    Chart {
                        ForEach(shown) { pt in
                            LineMark(x: .value("Date", pt.date), y: .value(label, pt.value))
                                .accessibilityHidden(true)
                            PointMark(x: .value("Date", pt.date), y: .value(label, pt.value))
                                .accessibilityLabel(pointLabel(pt, unit))
                                .accessibilityValue(Metric.format(pt.value, goal.metric))
                        }
                        if let start = p.start {
                            // The goal's own start, so earlier readings on the chart read as before it.
                            RuleMark(y: .value("Start", start))
                                .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
                                .foregroundStyle(.secondary)
                                .annotation(position: .bottom, alignment: .leading) {
                                    Text("Start \(Metric.format(start, goal.metric))").font(.caption2).foregroundStyle(.secondary)
                                }
                                .accessibilityHidden(true)
                        }
                        RuleMark(y: .value("Target", goal.targetValue))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                            .foregroundStyle(.green)
                            .annotation(position: .top, alignment: .leading) {
                                Text("Target \(Metric.format(goal.targetValue, goal.metric))").font(.caption2).foregroundStyle(.green)
                            }
                    }
                    .chartYScale(domain: yDomain(shown, target: goal.targetValue, start: p.start))
                    .chartXScale(range: .plotDimension(startPadding: 12, endPadding: 24))
                    .chartXAxis { xAxisMarks(unit) }
                    .padding(.horizontal, 4)
                    .frame(height: 220)
                    .accessibilityLabel(GoalMath.chartDescription(shown, metric: goal.metric, label: model.label(for: goal), start: p.start))
                    .accessibilityIdentifier("goalChart")
                }
                if goal.status != .dropped, let trend = GoalMath.trendText(p, metric: goal.metric) { Text(trend).font(.subheadline) }
                Text(GoalMath.paceText(p, metric: goal.metric, targetDate: goal.targetDate, status: goal.status))
                    .font(.subheadline).accessibilityIdentifier("goalPace")
                if goal.metric == Metric.oneRepMax {
                    Text("Estimated from your logged sets: weight × (1 + reps ÷ 30), best set each day.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            if let note = goal.note, !note.isEmpty { Section("Note") { Text(note) } }
            Section {
                Button("Edit goal") { editing = .edit(goal) }.accessibilityIdentifier("editGoal")
                if goal.status == .active {
                    Button("Mark achieved") { Task { await setStatus(goal, .achieved) } }.accessibilityIdentifier("markAchieved")
                    Button("Drop goal") { Task { await setStatus(goal, .dropped) } }.accessibilityIdentifier("dropGoal")
                } else {
                    Button("Make active again") { Task { await setStatus(goal, .active) } }.accessibilityIdentifier("markActive")
                }
                Button("Delete goal", role: .destructive) { confirmDelete = true }
                    .accessibilityIdentifier("deleteGoal")
                    // On the button, so on iPad the confirm points at it.
                    .confirmationDialog("Delete this goal?", isPresented: $confirmDelete, titleVisibility: .visible) {
                        Button("Delete", role: .destructive) {
                            Task {
                                if await model.changeGoals({ try await model.store.deleteGoal(goal) }) { dismiss() }
                            }
                        }
                        .accessibilityIdentifier("confirmDeleteGoal")
                    } message: {
                        Text("Your measurements and workouts stay. This can't be undone.")
                    }
            }
        }
        .navigationTitle(model.label(for: goal))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.reloadForGoals() }
        .reloadsGoals()
        .sheet(item: $editing) { GoalEditor(mode: $0) }
    }

    /// From 4 weeks before the goal was set. A body measurement shows every
    /// reading when there are few, else one a day plus the goal's start
    /// reading (GoalMath.chartPoints); the 1RM shows its best set a day.
    private func chartPoints(_ goal: Goal, _ p: GoalProgress) -> [GoalPoint] {
        let from = min(goal.startedAt, Date()).addingTimeInterval(-GoalMath.trendDays * 86_400)
        let points = p.points.filter { $0.date >= from }
        let isMeasurement = goal.metric != Metric.oneRepMax && goal.metric != Metric.workoutsPerWeek
        // Newest 200, but never without the start reading, so a goal older than 200 days still shows where it began.
        return isMeasurement
            ? GoalMath.chartPoints(points, startedAt: goal.startedAt, calendar: model.calendar)
            : GoalMath.trimmed(points, to: 200, keepingFrom: goal.startedAt)
    }

    private func yDomain(_ points: [GoalPoint], target: Double, start: Double? = nil) -> ClosedRange<Double> {
        let values = points.map(\.value) + [target] + (start.map { [$0] } ?? [])
        let lo = values.min()!, hi = values.max()!
        let pad = max((hi - lo) * 0.1, 1)
        return (lo - pad)...(hi + pad)
    }

    private func setStatus(_ goal: Goal, _ status: GoalStatus) async {
        if status == .active, let other = GoalMath.reactivationClash(goal, in: model.goals, exercises: model.exercises) {
            model.errorTitle = "Can't make this goal active"
            model.error = "You already have an active goal: \(model.label(for: other)), target \(Metric.format(other.targetValue, other.metric)). Mark that one achieved or drop it first."
            return
        }
        var g = goal
        g.status = status
        g.achievedAt = status == .achieved ? (goal.achievedAt ?? Date()) : nil
        await model.changeGoals { try await model.store.updateGoal(g) }
    }
}

/// X axis for the goal and history charts: hours when everything is on one day, dates and hours over a couple of days, else dates. Never seconds.
@AxisContentBuilder
private func xAxisMarks(_ unit: GoalMath.AxisUnit) -> some AxisContent {
    AxisMarks(values: .automatic(desiredCount: 4)) { _ in
        AxisGridLine()
        AxisTick()
        switch unit {
        case .hours: AxisValueLabel(format: Date.FormatStyle().hour().minute())
        case .datesAndHours: AxisValueLabel(format: Date.FormatStyle().day().month(.abbreviated).hour().minute())
        case .days: AxisValueLabel(format: Date.FormatStyle().day().month(.abbreviated))
        }
    }
}

/// What VoiceOver says for one plotted reading: its date, or its date and time when readings share a day.
private func pointLabel(_ pt: GoalPoint, _ unit: GoalMath.AxisUnit) -> String {
    pt.date.formatted(date: .abbreviated, time: unit == .days ? .omitted : .shortened)
}

struct MeasurementHistoryView: View {
    @Environment(AppModel.self) private var model
    let kind: String
    @State private var toDelete: BodyMeasurement?

    var body: some View {
        let rows = model.measurements.filter { $0.kind == kind }
        let plotted = GoalMath.historyPoints(rows.map { GoalPoint(date: $0.measuredAt, value: $0.value, sourceId: $0.id.uuidString) }, calendar: model.calendar)
        List {
            if plotted.count > 1 {
                let unit = GoalMath.axisUnit(plotted, calendar: model.calendar)
                Chart(plotted) { pt in
                    LineMark(x: .value("Date", pt.date), y: .value(Metric.label(kind), pt.value))
                        .accessibilityHidden(true)
                    PointMark(x: .value("Date", pt.date), y: .value(Metric.label(kind), pt.value))
                        .accessibilityLabel(pointLabel(pt, unit))
                        .accessibilityValue(Metric.format(pt.value, kind))
                }
                .chartYScale(domain: .automatic(includesZero: false))
                .chartXScale(range: .plotDimension(startPadding: 12, endPadding: 24))
                .chartXAxis { xAxisMarks(unit) }
                .padding(.horizontal, 4)
                .frame(height: 200)
                .accessibilityLabel(GoalMath.chartDescription(plotted, metric: kind, label: Metric.label(kind), readings: rows.count))
                .accessibilityIdentifier("measurementChart")
            }
            ForEach(rows.reversed()) { m in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(m.measuredAt.formatted(date: .abbreviated, time: .shortened))
                        Text(m.sourceName).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(Metric.format(m.value, kind)).monospacedDigit()
                }
                .accessibilityIdentifier("measurementRow")
                .swipeActions {
                    Button("Delete", role: .destructive) { toDelete = m }.accessibilityIdentifier("deleteMeasurement")
                }
            }
        }
        .navigationTitle(Metric.label(kind))
        // An alert, not a confirmation dialog: it says which reading, and
        // doesn't point at some other part of the screen.
        .alert(toDelete.map { "Delete \(Metric.format($0.value, kind)) on \($0.measuredAt.formatted(.dateTime.day().month(.abbreviated)))?" } ?? "",
               isPresented: .init(get: { toDelete != nil }, set: { if !$0 { toDelete = nil } }), presenting: toDelete
        ) { m in
            Button("Delete", role: .destructive) { Task { await model.deleteMeasurement(m) } }
                .accessibilityIdentifier("confirmDeleteMeasurement")
            Button("Cancel", role: .cancel) {}
        } message: { m in
            Text(m.source == HealthImport.source
                 ? "It stays in the Health app, but Gym won't import it again."
                 : "This can't be undone.")
        }
    }
}

struct GoalEditor: View {
    enum Mode: Identifiable {
        case new, edit(Goal)
        var id: String { if case .edit(let g) = self { g.id.uuidString } else { "new" } }
    }

    private enum Kind: String, CaseIterable, Identifiable {
        case weight, bodyFat, oneRepMax, workouts
        var id: String { rawValue }
        var metric: String {
            switch self {
            case .weight: Metric.weight
            case .bodyFat: Metric.bodyFat
            case .oneRepMax: Metric.oneRepMax
            case .workouts: Metric.workoutsPerWeek
            }
        }
        var title: String {
            switch self {
            case .weight: "Body weight"
            case .bodyFat: "Body fat"
            case .oneRepMax: "Exercise 1RM"
            case .workouts: "Workouts per week"
            }
        }
    }

    let mode: Mode
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind: Kind = .weight
    @State private var exerciseId: UUID?
    @State private var target = ""
    @State private var start = ""
    @State private var hasDate = false
    @State private var date = Calendar.current.date(byAdding: .month, value: 3, to: Date())!
    @State private var note = ""
    @State private var problem: String?
    @State private var saving = false

    private var editingGoal: Goal? { if case .edit(let g) = mode { g } else { nil } }
    private var metric: String { editingGoal?.metric ?? kind.metric }

    var body: some View {
        NavigationStack {
            Form {
                if let goal = editingGoal {
                    Section { Text(model.label(for: goal)).font(.headline) }
                } else {
                    Section {
                        Picker("Goal for", selection: $kind) {
                            ForEach(Kind.allCases) { Text($0.title).tag($0) }
                        }
                        .accessibilityIdentifier("goalKind")
                        if kind == .oneRepMax {
                            Picker("Exercise", selection: $exerciseId) {
                                Text("Choose").tag(UUID?.none)
                                ForEach(model.exercises) { Text($0.name).tag(UUID?.some($0.id)) }
                            }
                            .accessibilityIdentifier("goalExercise")
                        }
                    }
                }
                Section {
                    HStack {
                        TextField("Target", text: $target).keyboardType(.decimalPad).accessibilityIdentifier("goalTargetField")
                        Text(metric == Metric.workoutsPerWeek ? "a week" : Metric.unit(metric)).foregroundStyle(.secondary)
                    }
                    if editingGoal != nil {
                        HStack {
                            TextField("Start", text: $start).keyboardType(.decimalPad).accessibilityIdentifier("goalStartField")
                            Text(metric == Metric.workoutsPerWeek ? "" : Metric.unit(metric)).foregroundStyle(.secondary)
                        }
                    } else if let current = currentValue {
                        Text("Starts from now: \(Metric.format(current, metric))").font(.footnote).foregroundStyle(.secondary)
                    }
                    Toggle("Target date", isOn: $hasDate).accessibilityIdentifier("goalHasDate")
                    if hasDate {
                        DatePicker("By", selection: $date, in: Date()..., displayedComponents: .date)
                            .accessibilityIdentifier("goalDate")
                    }
                } header: { Text("Target") }
                Section("Note") { TextField("Optional", text: $note, axis: .vertical) }
                if let problem {
                    Text(problem).foregroundStyle(.red).accessibilityIdentifier("goalProblem")
                }
            }
            .navigationTitle(editingGoal == nil ? "New goal" : "Edit goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(saving).accessibilityIdentifier("saveGoal")
                }
            }
            .onAppear(perform: fill)
            // A clash message is about the old choice.
            .onChange(of: kind) { problem = nil }
            .onChange(of: exerciseId) { problem = nil }
        }
    }

    /// What a new goal saves as its start: the latest value on record, or
    /// for workouts per week the last 7 days' count (GoalMath.newGoalStart).
    private var currentValue: Double? {
        if kind == .oneRepMax && exerciseId == nil { return nil }
        let draft = Goal(metric: kind.metric, exerciseId: kind == .oneRepMax ? exerciseId : nil, targetValue: 0)
        return model.newGoalStart(for: draft)
    }

    private func fill() {
        guard let g = editingGoal else { return }
        target = NumberText.format(g.targetValue)
        start = g.startValue.map { NumberText.format($0) } ?? ""
        note = g.note ?? ""
        if let d = g.targetDate, let parsed = GoalMath.date(fromISO: d, calendar: model.calendar) {
            hasDate = true
            date = parsed
        }
    }

    private func number(_ text: String) -> Double? { NumberText.parse(text) }

    private func save() async {
        guard let t = number(target) else { problem = "Enter a target."; return }
        if let first = Metric.targetProblems(metric, t).first { problem = first; return }
        let targetDate = hasDate ? GoalMath.isoDate(date, calendar: model.calendar) : nil
        let trimmedNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
        saving = true
        defer { saving = false }
        if var g = editingGoal {
            g.targetValue = t
            g.targetDate = targetDate
            g.note = trimmedNote.isEmpty ? nil : trimmedNote
            if !start.trimmingCharacters(in: .whitespaces).isEmpty {
                guard let s = number(start) else { problem = "Start must be a number."; return }
                if let first = Metric.startProblems(metric, s, savedStart: g.startValue).first { problem = first; return }
                // Left as it was shown: keep the saved number exactly (the field rounds to two decimals).
                if g.startValue.map({ abs($0 - s) >= 0.005 }) ?? true { g.startValue = s }
            }
            if await model.changeGoals({ try await model.store.updateGoal(g) }) { dismiss() }
        } else {
            if kind == .oneRepMax && exerciseId == nil { problem = "Choose an exercise."; return }
            let ex = kind == .oneRepMax ? exerciseId : nil
            if GoalMath.clash(metric: kind.metric, exerciseId: ex, in: model.goals, exercises: model.exercises) != nil {
                problem = "There's already an active goal for this. Edit that one instead."
                return
            }
            let g = Goal(metric: kind.metric, exerciseId: ex, startValue: currentValue, targetValue: t,
                         targetDate: targetDate, note: trimmedNote.isEmpty ? nil : trimmedNote)
            if await model.changeGoals({ try await model.store.addGoal(g) }) { dismiss() }
        }
    }
}
