import Foundation

public struct OcclusionRect: Equatable, Sendable {
    public let minX: Double
    public let minY: Double
    public let maxX: Double
    public let maxY: Double

    public init(minX: Double, minY: Double, maxX: Double, maxY: Double) {
        self.minX = minX
        self.minY = minY
        self.maxX = maxX
        self.maxY = maxY
    }
}

public struct TopOcclusionClearance: Equatable, Sendable {
    public let top: Double
    public let topLeft: Double
    public let topRight: Double

    public static let zero = TopOcclusionClearance(top: 0, topLeft: 0, topRight: 0)

    public init(top: Double, topLeft: Double, topRight: Double) {
        self.top = top
        self.topLeft = topLeft
        self.topRight = topRight
    }
}

public enum LayoutOcclusion {
    private static func roundUpHalfPoint(_ value: Double) -> Double {
        guard value > 0 else { return 0 }
        return ceil(value * 2.0) / 2.0
    }

    public static func computeTopClearance(
        boundsWidth: Double,
        boundsHeight: Double,
        safeTop: Double,
        safeLeft: Double,
        safeRight: Double,
        occlusions: [OcclusionRect],
        headerHeight: Double = 50
    ) -> TopOcclusionClearance {
        guard boundsWidth > 0, boundsHeight > 0, headerHeight > 0 else {
            return .zero
        }

        let safeTopClamped = max(0, safeTop)
        let safeLeftClamped = max(0, safeLeft)
        let safeRightClamped = max(0, safeRight)

        let clampedRects: [OcclusionRect] = occlusions.compactMap { rect in
            guard rect.maxX > rect.minX, rect.maxY > rect.minY else { return nil }
            let minX = max(0, min(boundsWidth, rect.minX))
            let minY = max(0, min(boundsHeight, rect.minY))
            let maxX = max(0, min(boundsWidth, rect.maxX))
            let maxY = max(0, min(boundsHeight, rect.maxY))
            guard maxX > minX, maxY > minY else { return nil }
            return OcclusionRect(minX: minX, minY: minY, maxX: maxX, maxY: maxY)
        }

        func evaluate(effectiveTop: Double) -> (pushTop: Double, left: Double, right: Double) {
            let bandTop = effectiveTop
            let bandBottom = effectiveTop + headerHeight
            var pushTop = 0.0
            var extraLeft = 0.0
            var extraRight = 0.0

            for rect in clampedRects {
                // Skip regions already cleared by the top edge or located below the header band.
                if rect.maxY <= bandTop + 0.5 || rect.minY >= bandBottom {
                    continue
                }
                // Skip regions already completely inside the horizontal safe-area margins.
                if rect.maxX <= safeLeftClamped + 0.5 || rect.minX >= boundsWidth - safeRightClamped - 0.5 {
                    continue
                }

                let isRightCorner = rect.minX >= boundsWidth * 0.55
                    && rect.maxX >= boundsWidth - safeRightClamped - 36
                let isLeftCorner = rect.maxX <= boundsWidth * 0.45
                    && rect.minX <= safeLeftClamped + 36

                if isRightCorner && !isLeftCorner {
                    let neededRight = max(0, (boundsWidth - rect.minX) - safeRightClamped)
                    let remainingWidth = boundsWidth - safeLeftClamped - safeRightClamped - neededRight
                    if neededRight <= 120 && remainingWidth >= 260 {
                        extraRight = max(extraRight, neededRight)
                    } else {
                        pushTop = max(pushTop, rect.maxY)
                    }
                } else if isLeftCorner && !isRightCorner {
                    let neededLeft = max(0, rect.maxX - safeLeftClamped)
                    let remainingWidth = boundsWidth - safeLeftClamped - safeRightClamped - neededLeft
                    if neededLeft <= 120 && remainingWidth >= 260 {
                        extraLeft = max(extraLeft, neededLeft)
                    } else {
                        pushTop = max(pushTop, rect.maxY)
                    }
                } else {
                    pushTop = max(pushTop, rect.maxY)
                }
            }
            return (pushTop, extraLeft, extraRight)
        }

        let pass1 = evaluate(effectiveTop: safeTopClamped)
        let resolvedTop = roundUpHalfPoint(pass1.pushTop)
        let finalPass: (pushTop: Double, left: Double, right: Double)
        if resolvedTop > safeTopClamped {
            finalPass = evaluate(effectiveTop: resolvedTop)
        } else {
            finalPass = pass1
        }

        return TopOcclusionClearance(
            top: roundUpHalfPoint(max(resolvedTop, finalPass.pushTop)),
            topLeft: roundUpHalfPoint(finalPass.left),
            topRight: roundUpHalfPoint(finalPass.right)
        )
    }
}
