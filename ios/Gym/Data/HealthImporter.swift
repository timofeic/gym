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
    /// Every piece of state is per signed-in person (see HealthImport.defaultsKey).
    private func key(_ name: String, _ userId: UUID) -> String { HealthImport.defaultsKey(name, userId: userId) }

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
        defaults.removeObject(forKey: key("lastImport", userId)) // the old single date, before it was kept per kind
        for kind in HealthReading.Kind.allCases { defaults.removeObject(forKey: lastImportKey(kind, userId)) }
    }

    private func lastImportKey(_ kind: HealthReading.Kind, _ userId: UUID) -> String { HealthImport.lastImportKey(kind, userId: userId) }

    /// For each kind: samples since its last import (minus a month, to catch
    /// late syncs), or everything when `full` or when that kind has never
    /// returned samples. HealthKit reports denied access as no samples, so
    /// until samples come back each import reads the whole history; once
    /// access is granted in Settings, the next import gets all of it.
    func readings(for userId: UUID, full: Bool = false) async throws -> [HealthReading] {
        var out: [HealthReading] = []
        for (type, kind, unit) in types {
            let last = defaults.object(forKey: lastImportKey(kind, userId)) as? Date
            let since = HealthImport.queryStart(lastImport: last, full: full)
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

    /// Records the import for the kinds that returned samples, and only those.
    /// `date` should be when the read started, so nothing added meanwhile is missed.
    func markImported(_ readings: [HealthReading], for userId: UUID, at date: Date) {
        for kind in HealthImport.importedKinds(readings) { defaults.set(date, forKey: lastImportKey(kind, userId)) }
    }
}
