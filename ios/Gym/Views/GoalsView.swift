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
            Section("Goals") {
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
            await model.reloadGoals()
            await model.reload(.workouts)
            await model.importFromHealth()
        }
        .sheet(item: $editing) { GoalEditor(mode: $0) }
    }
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
                StatusBadge(status: status)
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
                Text(GoalMath.paceText(progress, metric: goal.metric, targetDate: goal.targetDate, status: status))
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }
}

struct StatusBadge: View {
    let status: GoalStatus
    var body: some View {
        let (text, color): (String, Color) = switch status {
        case .active: ("Active", .blue)
        case .achieved: ("Achieved", .green)
        case .dropped: ("Dropped", .gray)
        }
        Text(text).font(.caption2.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.18), in: Capsule())
            .foregroundStyle(color)
            .accessibilityIdentifier("status-\(status.rawValue)")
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
        let status = GoalMath.shownStatus(goal, p)
        let shown = chartPoints(goal, p)
        return List {
            Section {
                HStack { StatusBadge(status: status); Spacer() }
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
                    Chart {
                        ForEach(shown) { pt in
                            LineMark(x: .value("Date", pt.date), y: .value(Metric.label(goal.metric), pt.value))
                            PointMark(x: .value("Date", pt.date), y: .value(Metric.label(goal.metric), pt.value))
                        }
                        RuleMark(y: .value("Target", goal.targetValue))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                            .foregroundStyle(.green)
                            .annotation(position: .top, alignment: .leading) {
                                Text("Target \(Metric.format(goal.targetValue, goal.metric))").font(.caption2).foregroundStyle(.green)
                            }
                    }
                    .chartYScale(domain: yDomain(shown, target: goal.targetValue))
                    .frame(height: 220)
                    .accessibilityIdentifier("goalChart")
                }
                if let trend = GoalMath.trendText(p, metric: goal.metric) { Text(trend).font(.subheadline) }
                Text(GoalMath.paceText(p, metric: goal.metric, targetDate: goal.targetDate, status: status))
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
                Button("Delete goal", role: .destructive) { confirmDelete = true }.accessibilityIdentifier("deleteGoal")
            }
        }
        .navigationTitle(model.label(for: goal))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.reloadGoals(); await model.reload(.workouts) }
        .sheet(item: $editing) { GoalEditor(mode: $0) }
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

    /// From 4 weeks before the goal was set, so the chart shows where it started.
    private func chartPoints(_ goal: Goal, _ p: GoalProgress) -> [GoalPoint] {
        let from = min(goal.startedAt, Date()).addingTimeInterval(-GoalMath.trendDays * 86_400)
        return Array(p.points.filter { $0.date >= from }.suffix(200))
    }

    private func yDomain(_ points: [GoalPoint], target: Double) -> ClosedRange<Double> {
        let values = points.map(\.value) + [target]
        let lo = values.min()!, hi = values.max()!
        let pad = max((hi - lo) * 0.1, 1)
        return (lo - pad)...(hi + pad)
    }

    private func setStatus(_ goal: Goal, _ status: GoalStatus) async {
        if status == .active, let other = GoalMath.reactivationClash(goal, in: model.goals, exercises: model.exercises) {
            model.errorTitle = "Can't make this goal active"
            model.error = "There's already an active goal for \(model.label(for: other)) (target \(Metric.format(other.targetValue, other.metric))). Mark that one achieved or drop it first."
            return
        }
        var g = goal
        g.status = status
        g.achievedAt = status == .achieved ? (goal.achievedAt ?? Date()) : nil
        await model.changeGoals { try await model.store.updateGoal(g) }
    }
}

struct MeasurementHistoryView: View {
    @Environment(AppModel.self) private var model
    let kind: String

    var body: some View {
        let rows = model.measurements.filter { $0.kind == kind }
        List {
            if rows.count > 1 {
                Chart(rows) { m in
                    LineMark(x: .value("Date", m.measuredAt), y: .value(Metric.label(kind), m.value))
                }
                .chartYScale(domain: .automatic(includesZero: false))
                .frame(height: 200)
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
            }
        }
        .navigationTitle(Metric.label(kind))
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
                    Section("Goal for") {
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
                        Text(Metric.unit(metric).isEmpty ? "a week" : Metric.unit(metric)).foregroundStyle(.secondary)
                    }
                    if editingGoal != nil {
                        HStack {
                            TextField("Start", text: $start).keyboardType(.decimalPad).accessibilityIdentifier("goalStartField")
                            Text("start").foregroundStyle(.secondary)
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
        }
    }

    /// The latest value on record, which a new goal starts from.
    private var currentValue: Double? {
        let draft = Goal(metric: kind.metric, exerciseId: kind == .oneRepMax ? exerciseId : nil, targetValue: 0)
        if kind == .oneRepMax && exerciseId == nil { return nil }
        return model.progress(for: draft).current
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
                guard let s = number(start), s >= 0 else { problem = "Start must be a number."; return }
                g.startValue = s
            }
            if await model.changeGoals({ try await model.store.updateGoal(g) }) { dismiss() }
        } else {
            if kind == .oneRepMax && exerciseId == nil { problem = "Choose an exercise."; return }
            let ex = kind == .oneRepMax ? exerciseId : nil
            if GoalMath.clash(metric: kind.metric, exerciseId: ex, in: model.goals, exercises: model.exercises) != nil {
                problem = "There's already an active goal for this. Edit that one instead."
                return
            }
            let g = Goal(metric: kind.metric, exerciseId: ex, startValue: currentValue.map(GoalMath.round1), targetValue: t,
                         targetDate: targetDate, note: trimmedNote.isEmpty ? nil : trimmedNote)
            if await model.changeGoals({ try await model.store.addGoal(g) }) { dismiss() }
        }
    }
}
