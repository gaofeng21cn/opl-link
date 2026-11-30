import Foundation
import zlib

public enum Gzip {
    public static func decompress(_ data: Data, maximum: Int) throws -> Data {
        guard !data.isEmpty, maximum >= 0, let inputCount = uInt(exactly: data.count) else {
            throw LinkError.invalidResponse
        }
        var stream = z_stream()
        guard inflateInit2_(&stream, 16 + MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw LinkError.invalidResponse
        }
        defer { inflateEnd(&stream) }

        return try data.withUnsafeBytes { input in
            stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = inputCount
            var result = Data()
            var chunk = [UInt8](repeating: 0, count: 32 * 1024)
            while true {
                // One extra byte detects overflow while allowing the trailer at the exact limit.
                let capacity = min(chunk.count - 1, maximum - result.count) + 1
                let status = chunk.withUnsafeMutableBufferPointer { output in
                    stream.next_out = output.baseAddress
                    stream.avail_out = uInt(capacity)
                    return inflate(&stream, Z_NO_FLUSH)
                }
                let written = capacity - Int(stream.avail_out)
                guard written <= maximum - result.count else { throw LinkError.invalidResponse }
                result.append(contentsOf: chunk.prefix(written))
                if status == Z_STREAM_END {
                    guard stream.avail_in == 0 else { throw LinkError.invalidResponse }
                    return result
                }
                guard status == Z_OK else { throw LinkError.invalidResponse }
            }
        }
    }
}
