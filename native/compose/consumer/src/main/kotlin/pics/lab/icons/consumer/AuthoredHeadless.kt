package pics.lab.icons.consumer

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import client.icons.clientBeacon2
import client.icons.focusBeacon
import kotlinx.coroutines.runBlocking
import org.jetbrains.skia.EncodedImageFormat
import pics.lab.icons.Icon
import pics.lab.icons.IconMotion
import pics.lab.icons.IconVariant
import pics.lab.icons.rememberIconMotion
import java.awt.image.BufferedImage
import java.io.File
import javax.imageio.ImageIO

/** Same authored symbol identity, two client looks, normal installed Icon and Motion. */
@OptIn(ExperimentalComposeUiApi::class)
fun headlessAuthoredSmoke() = runBlocking {
    val edge = 120
    val background = listOf(0xfff4f4f6.toInt(), 0xff192130.toInt())
    val tint = listOf(0x9a238798.toInt(), 0xb3ffc665.toInt())
    val static = mutableStateOf(false)
    lateinit var first: IconMotion
    lateinit var second: IconMotion
    check(focusBeacon.id == clientBeacon2.id && focusBeacon !== clientBeacon2)
    val scene = ImageComposeScene(width = edge * 2, height = edge) {
        CompositionLocalProvider(LocalDensity provides Density(1f)) {
            Row {
                Box(Modifier.size(edge.dp).background(Color(background[0]))) {
                    first = rememberIconMotion(focusBeacon, IconVariant.Filled, initialWeight = 400f, initialOpsz = 24f)
                    if (static.value) Icon(focusBeacon, Color(tint[0]), size = edge.dp, variant = IconVariant.Filled, weight = 600f, opsz = 48f)
                    else Icon(focusBeacon, Color(tint[0]), size = edge.dp, motion = first)
                }
                Box(Modifier.size(edge.dp).background(Color(background[1]))) {
                    second = rememberIconMotion(clientBeacon2, IconVariant.Filled, initialWeight = 400f, initialOpsz = 24f)
                    Icon(clientBeacon2, Color(tint[1]), size = edge.dp, motion = second)
                }
            }
        }
    }
    fun frame(time: Long) = scene.render(time).use { image -> image.encodeToData(EncodedImageFormat.PNG)!!.use { it.bytes } }
    fun raster(bytes: ByteArray) = ImageIO.read(bytes.inputStream())
    fun half(image: BufferedImage, tile: Int) = image.getRGB(tile * edge, 0, edge, edge, null, 0, edge)
    fun expected(tile: Int, painted: Boolean, shift: Int): Int {
        val bg = (background[tile] shr shift) and 255
        if (!painted) return bg
        val fg = (tint[tile] shr shift) and 255
        val alpha = tint[tile] ushr 24
        return (alpha * fg + (255 - alpha) * bg + 127) / 255
    }
    fun pixel(image: BufferedImage, tile: Int, x: Int, y: Int, painted: Boolean, label: String) {
        val argb = image.getRGB(tile * edge + x, y)
        check(argb ushr 24 == 255 && listOf(16, 8, 0).all { shift ->
            Math.abs(((argb shr shift) and 255) - expected(tile, painted, shift)) <= 2
        }) { "$label: unexpected pixel $tile/$x/$y = ${argb.toUInt().toString(16)}" }
    }
    try {
        val start = raster(frame(0L))
        for (tile in 0..1) {
            pixel(start, tile, 60, 60, false, "the cutout must preserve the application's background")
            pixel(start, tile, 85, 60, true, "translucent tint must apply once to this tile's ink")
        }
        pixel(start, 0, 84, 84, false, "round instance must not pick up its neighbour's rounded square")
        pixel(start, 1, 84, 84, true, "client corner must not pick up the neutral circle")
        pixel(start, 1, 92, 27, true, "author's signal must start above and to the right")
        pixel(start, 1, 33, 97, false, "the future signal position must still be empty")

        second.effect("scan", to = .47f, durationMillis = 0).finish()
        val turning = raster(frame(16_000_000L))
        check(half(start, 0).contentEquals(half(turning, 0))) { "client motion changed the other symbol with the same ID" }
        pixel(turning, 1, 92, 27, false, "the old signal position must be empty")
        pixel(turning, 1, 33, 97, true, "the same authorial scan must move the client signal to 171 degrees")
        pixel(turning, 1, 60, 60, false, "motion must not turn the cutout into background-coloured ink")

        first.setState("active", durationMillis = 0).finish()
        val active = raster(frame(24_000_000L))
        pixel(active, 0, 84, 84, true, "the named state must choose the authored client shape")
        check(half(active, 1).contentEquals(half(turning, 1))) { "switching state moved the other illustration" }
        first.setState("idle", durationMillis = 0).finish()
        check(half(raster(frame(28_000_000L)), 0).contentEquals(half(start, 0))) { "returning to idle changed the authored default" }

        first.setOptics(600f, 48f, 0).finish()
        val finishedBytes = frame(32_000_000L)
        val finished = raster(finishedBytes)
        check(!half(start, 0).contentEquals(half(finished, 0))) { "native optics left the authored contour unchanged" }
        check(half(turning, 1).contentEquals(half(finished, 1))) { "changing neutral optics moved or recoloured the client icon" }
        static.value = true
        check(half(finished, 0).contentEquals(half(raster(frame(48_000_000L)), 0))) { "the optical endpoint disagrees with a normal static Icon" }
        second.effect("scan", to = 0f, durationMillis = 0).finish()
        check(half(start, 1).contentEquals(half(raster(frame(64_000_000L)), 1))) { "returning this client gesture did not restore its raster" }
        File("build/native-icons-authored-headless.png").apply { parentFile.mkdirs(); writeBytes(finishedBytes) }
        println("Installed authored Compose icons: two client shapes with one identity, two translucent tints and cutouts, named state, isolated gesture, optical endpoint and exact return")
    } finally { scene.close() }
}
