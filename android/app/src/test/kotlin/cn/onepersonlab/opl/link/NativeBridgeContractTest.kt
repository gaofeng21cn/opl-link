package cn.onepersonlab.opl.link

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class NativeBridgeContractTest {
    @Test
    fun androidBridgeInfoMatchesSharedContractSchema() {
        val info = NativeBridge.buildInfoJson()
        assertEquals("android", info.getString("platform"))
        val caps = info.getJSONObject("capabilities")
        assertTrue(caps.getBoolean("appUpdate"))
        assertTrue(caps.getBoolean("haptic"))
        assertTrue(caps.getBoolean("shareFile"))
        assertFalse(caps.getBoolean("phoneCapabilities"))
        assertFalse(caps.getBoolean("pushNotifications"))

        val script = NativeBridge.bootstrapScript()
        assertTrue(script.contains("__OPL_LINK_NATIVE__"))
        assertTrue(script.contains("__OplAndroidHost.postMessage"))

        val sharedContract = listOf(
            File("../shared/native-bridge-contract.json"),
            File("shared/native-bridge-contract.json"),
        ).firstOrNull { it.isFile }
        if (sharedContract != null) {
            val contract = JSONObject(sharedContract.readText())
            assertEquals("__OPL_LINK_NATIVE__", contract.getString("global"))
            val methods = contract.getJSONArray("methods")
            val names = (0 until methods.length()).map { methods.getString(it) }
            assertTrue(names.contains("shareFile"))
        }
    }
}
