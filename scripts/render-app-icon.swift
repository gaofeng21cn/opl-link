// Original geometric mark. No third-party artwork or SF Symbols image is embedded.
import AppKit
let size = CGSize(width: 1024, height: 1024)
let context = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 4096, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
NSColor(calibratedRed: 0.953, green: 0.965, blue: 0.985, alpha: 1).setFill()
NSRect(origin: .zero, size: size).fill()
let blue = NSColor(calibratedRed: 0.298, green: 0.396, blue: 0.678, alpha: 1)
blue.setStroke()
func link(_ center: CGPoint) {
    let path = NSBezierPath(roundedRect: NSRect(x: -192, y: -112, width: 384, height: 224), xRadius: 112, yRadius: 112)
    let transform = AffineTransform(translationByX: center.x, byY: center.y)
    var rotate = AffineTransform(rotationByDegrees: 42)
    rotate.append(transform)
    path.transform(using: rotate)
    path.lineWidth = 62
    path.lineCapStyle = .round
    path.stroke()
}
link(CGPoint(x: 408, y: 408))
link(CGPoint(x: 616, y: 616))
NSGraphicsContext.restoreGraphicsState()
let bitmap = NSBitmapImageRep(cgImage: context.makeImage()!)
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png"))
