import Foundation

/// Validate wire JSON before Foundation decoding: duplicate object names, including
/// escaped spellings, must never select different identities on the two peers.
public enum RemoteWire {
    public static let maxMessageBytes = 4 * 1024 * 1024
    public static let chunkBytes = 48 * 1024
    public static func decode(_ data: Data, maximum: Int = maxMessageBytes) throws -> JSONValue {
        guard data.count <= maximum, String(data: data, encoding: .utf8) != nil else { throw LinkError.invalidResponse }
        var scanner = JSONScanner(bytes: Array(data))
        try scanner.value(depth: 0); scanner.whitespace()
        guard scanner.offset == scanner.bytes.count else { throw LinkError.invalidResponse }
        return try JSONValue.decode(data)
    }
    public static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    public static func unbase64URL(_ value: String) throws -> Data {
        guard !value.isEmpty, value.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95 }), value.count % 4 != 1,
              let data = Data(base64Encoded: value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + String(repeating: "=", count: (4 - value.count % 4) % 4)),
              base64URL(data) == value else { throw LinkError.invalidResponse }
        return data
    }
    public static func unbase64(_ value: String) throws -> Data {
        guard let data = Data(base64Encoded: value), data.base64EncodedString() == value else { throw LinkError.invalidResponse }
        return data
    }
    static func integer(_ value: JSONValue, minimum: Int = 0, maximum: Int = 9_007_199_254_740_991) throws -> Int {
        guard let number = value.number, number.isFinite, number >= Double(minimum), number <= Double(maximum), number.rounded(.towardZero) == number else { throw LinkError.invalidResponse }
        return Int(number)
    }
    static func envelope(_ type: String, _ payload: JSONValue, id: String = UUID().uuidString) -> JSONValue {
        .object(["v": .number(1), "id": .string(id), "timestamp": .number((Date().timeIntervalSince1970 * 1000).rounded()), "type": .string(type), "payload": payload])
    }
    static func validateEnvelope(_ value: JSONValue) throws -> (String, JSONValue) {
        guard value["v"].number == 1, let id = value["id"].string, !id.isEmpty,
              let type = value["type"].string else { throw LinkError.invalidResponse }
        _ = try integer(value["timestamp"], minimum: 1)
        return (type, value["payload"])
    }
}

private struct JSONScanner {
    let bytes: [UInt8]
    let decoder = JSONDecoder()
    var offset = 0
    mutating func whitespace() { while offset < bytes.count && [9, 10, 13, 32].contains(bytes[offset]) { offset += 1 } }
    mutating func take(_ byte: UInt8) throws { guard offset < bytes.count, bytes[offset] == byte else { throw LinkError.invalidResponse }; offset += 1 }
    mutating func string() throws -> String {
        let start = offset; try take(34)
        var hasEscape = false
        while offset < bytes.count {
            let byte = bytes[offset]; offset += 1
            if byte == 34 {
                if !hasEscape {
                    return String(decoding: bytes[(start + 1)..<(offset - 1)], as: UTF8.self)
                }
                return try decoder.decode(String.self, from: Data(bytes[start..<offset]))
            }
            guard byte >= 32 else { throw LinkError.invalidResponse }
            if byte == 92 {
                hasEscape = true
                guard offset < bytes.count else { throw LinkError.invalidResponse }
                offset += 1
            }
        }
        throw LinkError.invalidResponse
    }
    mutating func value(depth: Int) throws {
        whitespace(); guard depth <= 64, offset < bytes.count else { throw LinkError.invalidResponse }
        switch bytes[offset] {
        case 123:
            offset += 1; whitespace(); var keys: Set<String> = []
            if offset < bytes.count, bytes[offset] == 125 { offset += 1; return }
            while true {
                whitespace(); let key = try string(); guard keys.insert(key).inserted else { throw LinkError.invalidResponse }
                whitespace(); try take(58); try value(depth: depth + 1); whitespace()
                guard offset < bytes.count else { throw LinkError.invalidResponse }
                if bytes[offset] == 125 { offset += 1; return }; try take(44)
            }
        case 91:
            offset += 1; whitespace()
            if offset < bytes.count, bytes[offset] == 93 { offset += 1; return }
            while true { try value(depth: depth + 1); whitespace(); guard offset < bytes.count else { throw LinkError.invalidResponse }; if bytes[offset] == 93 { offset += 1; return }; try take(44) }
        case 34: _ = try string()
        default:
            let start = offset
            while offset < bytes.count && ![9,10,13,32,44,93,125].contains(bytes[offset]) { offset += 1 }
            guard start < offset else { throw LinkError.invalidResponse }
            _ = try decoder.decode(JSONValue.self, from: Data(bytes[start..<offset]))
        }
    }
}

/// DSH Remote v1 plaintext framing, applied before/after the Noise library.
public struct SecureMessageCodec {
    private struct Assembly { let total: Int; let size: Int; var next = 0; var data = Data() }
    private var nextID: UInt32 = 1
    private var assemblies: [UInt32: Assembly] = [:]
    public init() {}
    public mutating func encode(_ data: Data) throws -> [Data] {
        guard data.count <= RemoteWire.maxMessageBytes else { throw LinkError.invalidResponse }
        if data.count <= RemoteWire.chunkBytes { return [data] }
        let id = nextID; nextID = id == UInt32.max ? 1 : id + 1
        let total = (data.count + RemoteWire.chunkBytes - 1) / RemoteWire.chunkBytes
        return (0..<total).map { index in
            var frame = Data([68,83,72,70,1]); frame.appendBE(id); frame.appendBE(UInt16(index)); frame.appendBE(UInt16(total)); frame.appendBE(UInt32(data.count))
            frame.append(data[(index * RemoteWire.chunkBytes)..<min(data.count, (index + 1) * RemoteWire.chunkBytes)])
            return frame
        }
    }
    public mutating func decode(_ frame: Data) throws -> Data? {
        guard frame.count <= RemoteWire.chunkBytes + 17 else { throw LinkError.invalidResponse }
        guard frame.starts(with: [68,83,72,70]) else { guard frame.count <= RemoteWire.chunkBytes else { throw LinkError.invalidResponse }; return frame }
        guard frame.count >= 17, frame[4] == 1 else { throw LinkError.invalidResponse }
        let id = UInt32(frame.readBE(5, 4)), index = frame.readBE(9, 2), total = frame.readBE(11, 2), size = frame.readBE(13, 4)
        guard id != 0, total >= 2, index < total, size > RemoteWire.chunkBytes, size <= RemoteWire.maxMessageBytes,
              total == (size + RemoteWire.chunkBytes - 1) / RemoteWire.chunkBytes,
              frame.count - 17 == min(RemoteWire.chunkBytes, size - index * RemoteWire.chunkBytes) else { throw LinkError.invalidResponse }
        if assemblies[id] == nil {
            guard index == 0, assemblies.count < 8 else { throw LinkError.invalidResponse }
            assemblies[id] = Assembly(total: total, size: size)
        }
        guard var assembly = assemblies[id], assembly.total == total, assembly.size == size, assembly.next == index else { throw LinkError.invalidResponse }
        assembly.data.append(frame.dropFirst(17)); assembly.next += 1
        if assembly.next == total { assemblies.removeValue(forKey: id); guard assembly.data.count == size else { throw LinkError.invalidResponse }; return assembly.data }
        assemblies[id] = assembly; return nil
    }
}
private extension Data {
    mutating func appendBE<T: FixedWidthInteger>(_ number: T) { var value = number.bigEndian; Swift.withUnsafeBytes(of: &value) { append(contentsOf: $0) } }
    func readBE(_ offset: Int, _ count: Int) -> Int { self[offset..<(offset + count)].reduce(0) { ($0 << 8) | Int($1) } }
}
