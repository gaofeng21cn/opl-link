import Testing
@testable import LinkCore

@Suite("LayoutOcclusion")
struct LayoutOcclusionTests {
    @Test func standardSlabDynamicIslandClearedBySafeTop() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 402,
            boundsHeight: 874,
            safeTop: 59,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [OcclusionRect(minX: 138, minY: 11, maxX: 264, maxY: 54)]
        )
        #expect(clearance == .zero)
    }

    @Test func outerScreenHorizontalStatusBarClearsTopRightCamera() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 54,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [OcclusionRect(minX: 396, minY: 0, maxX: 466, maxY: 50)]
        )
        #expect(clearance == .zero)
    }

    @Test func outerScreenTopRightCameraDipsBelowSafeTopAddsRightClearance() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 34,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [OcclusionRect(minX: 398, minY: 0, maxX: 466, maxY: 54)]
        )
        #expect(clearance == TopOcclusionClearance(top: 0, topLeft: 0, topRight: 68))
    }

    @Test func topLeftCornerCameraAddsLeftClearance() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 34,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [OcclusionRect(minX: 0, minY: 0, maxX: 66, maxY: 54)]
        )
        #expect(clearance == TopOcclusionClearance(top: 0, topLeft: 66, topRight: 0))
    }

    @Test func verticalBarActiveDoesNotDoublePadCameraInsideSafeRight() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 0,
            safeLeft: 0,
            safeRight: 84,
            occlusions: [OcclusionRect(minX: 398, minY: 0, maxX: 466, maxY: 54)]
        )
        #expect(clearance == .zero)
    }

    @Test func topCenterOcclusionPushesTopDownWithoutRedundantSidePadding() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 30,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [
                OcclusionRect(minX: 160, minY: 0, maxX: 306, maxY: 54),
                OcclusionRect(minX: 410, minY: 0, maxX: 466, maxY: 48)
            ]
        )
        #expect(clearance == TopOcclusionClearance(top: 54, topLeft: 0, topRight: 0))
    }

    @Test func occlusionBelowHeaderBandIsIgnored() {
        let clearance = LayoutOcclusion.computeTopClearance(
            boundsWidth: 466,
            boundsHeight: 678,
            safeTop: 44,
            safeLeft: 0,
            safeRight: 0,
            occlusions: [OcclusionRect(minX: 398, minY: 120, maxX: 466, maxY: 170)]
        )
        #expect(clearance == .zero)
    }
}
