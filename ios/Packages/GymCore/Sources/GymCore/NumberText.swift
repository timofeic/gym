import Foundation

/// Numbers in text fields, in the person's locale. Filled without thousands
/// separators, and read back so that "1,000" is a thousand, never 1.
public enum NumberText {
    /// "1000", "84.5" (or "84,5" where a comma is the decimal mark). Up to 2 decimals.
    public static func format(_ value: Double, locale: Locale = .current) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)).grouping(.never).locale(locale))
    }

    /// Reads a typed number. The locale's decimal mark is the decimal point and
    /// its thousands separator is ignored. Without the locale's decimal mark,
    /// the other mark ("," or ".") is a thousands separator only when it sits
    /// exactly like one ("1,000", "12.345.678"); otherwise it's the decimal
    /// point, so "84,5" works on an English phone and "84.5" on a German one.
    public static func parse(_ text: String, locale: Locale = .current) -> Double? {
        let spaces: Set<Character> = [" ", "\u{00A0}", "\u{202F}", "\u{2009}"]
        var s = String(text.filter { !spaces.contains($0) })
        guard !s.isEmpty else { return nil }
        let decimal = locale.decimalSeparator ?? "."
        let other = decimal == "," ? "." : ","
        let grouping = locale.groupingSeparator.flatMap { spaces.contains(Character($0)) || $0.isEmpty ? nil : $0 } ?? other
        if s.contains(decimal) {
            s = s.replacingOccurrences(of: grouping, with: "")
            if grouping != other { s = s.replacingOccurrences(of: other, with: "") }
            s = s.replacingOccurrences(of: decimal, with: ".")
        } else if s.contains(other) {
            let parts = s.components(separatedBy: other)
            let looksGrouped = parts.count >= 2 && (1...3).contains(parts[0].count) && parts.dropFirst().allSatisfy { $0.count == 3 }
            s = looksGrouped ? parts.joined() : s.replacingOccurrences(of: other, with: ".")
        }
        guard s.allSatisfy({ $0.isNumber || $0 == "." || $0 == "-" }), let v = Double(s), v.isFinite else { return nil }
        return v
    }
}

/// Reads every row of a query page by page, newest first, so PostgREST's row
/// cap (max_rows, 1000 here) never cuts off the newest rows. Stops at an
/// empty page, or at `maxRows`.
public enum Paging {
    public static func collect<T: Sendable>(pageSize: Int = 1000, maxRows: Int,
                                            fetch: @Sendable (_ from: Int, _ to: Int) async throws -> [T]) async throws -> [T] {
        var out: [T] = []
        while out.count < maxRows {
            let from = out.count
            let to = min(from + pageSize, maxRows) - 1
            let page = try await fetch(from, to)
            // Only an empty page is the end: a short one may just be the
            // server's own cap being smaller than the page asked for.
            if page.isEmpty { break }
            out += page
        }
        return Array(out.prefix(maxRows))
    }
}
