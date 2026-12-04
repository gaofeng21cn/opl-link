import AppKit
import Foundation

// Syncs the canonical 1254px OPL Liquid Glass brand mark to the 1024x1024 RGBA macOS MenuBar AppIcon
// (preserving the exact 824x824 [100..923] squircle and transparent outer corners).
let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let srcURL = root.appendingPathComponent("assets/branding/opl-link-logo.png")
let dstURL = root.appendingPathComponent("Resources/OPLLinkMenuBar/AppIcon.png")

guard let src = NSImage(contentsOf: srcURL),
      let rep = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
      ),
      let ctx = NSGraphicsContext(bitmapImageRep: rep) else {
    fatalError("Unable to load canonical OPL Link logo at \(srcURL.path)")
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = ctx
ctx.imageInterpolation = .high
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: 1024, height: 1024).fill(using: .copy)
src.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024), from: .zero, operation: .sourceOver, fraction: 1.0)
NSGraphicsContext.restoreGraphicsState()

try FileManager.default.createDirectory(at: dstURL.deletingLastPathComponent(), withIntermediateDirectories: true)
try rep.representation(using: .png, properties: [:])!.write(to: dstURL)
print("Synced 1024x1024 RGBA macOS AppIcon to \(dstURL.path)")
