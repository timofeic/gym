import Foundation
import GymCore
import HealthKit

/// Reads body weight and body fat from Apple Health (where a smart scale
/// writes them). Read only: Gym never writes to Health. Saying no is fine:
/// HealthKit then just returns no samples.
@MainActor
final class HealthImporter {
    static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    private let store = HKHealthStore()
    private let types: [(HKQuantityType, HealthReading.Kind, HKUnit)] = [
        (HKQuantityType(.bodyMass), .bodyMass, .gramUnit(with: .kilo)),
        (HKQuantityType(.bodyFatPercentage), .bodyFatFraction, .percent()),
    ]

    private let defaults = UserDefaults.standard
    private func key(_ name: String, _ userId: UUID) -> String { "health.\(name).\(userId.uuidString)" }

    /// The person has been asked (and may have said yes) on this phone.
    func isConnected(for userId: UUID) -> Bool { defaults.bool(forKey: key("connected", userId)) }

    /// Shows Apple's Health permission sheet (only the first time; after that
    /// it returns straight away).
    func requestAccess(for userId: UUID) async throws {
        try await store.requestAuthorization(toShare: [], read: Set(types.map(\.0)))
        defaults.set(true, forKey: key("connected", userId))
    }

    func disconnect(for userId: UUID) {
        defaults.removeObject(forKey: key("connected", userId))
        defaults.removeObject(forKey: key("lastImport", userId))
    }

    /// Samples since the last import (minus a month, to catch late syncs), or
    /// everything the first time or when `full`.
    func readings(for userId: UUID, full: Bool = false) async throws -> [HealthReading] {
        let last = full ? nil : defaults.object(forKey: key("lastImport", userId)) as? Date
        let since = last?.addingTimeInterval(-30 * 86_400)
        var out: [HealthReading] = []
        for (type, kind, unit) in types {
            let predicate = since.map { HKQuery.predicateForSamples(withStart: $0, end: nil) }
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.quantitySample(type: type, predicate: predicate)],
                sortDescriptors: [SortDescriptor(\.startDate)]
            )
            for sample in try await descriptor.result(for: store) {
                out.append(HealthReading(sampleId: sample.uuid, kind: kind, value: sample.quantity.doubleValue(for: unit), date: sample.startDate))
            }
        }
        return out
    }

    func markImported(for userId: UUID, at date: Date = Date()) {
        defaults.set(date, forKey: key("lastImport", userId))
    }
}
