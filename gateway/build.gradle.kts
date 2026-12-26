import java.security.MessageDigest
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import com.sun.net.httpserver.HttpServer

plugins {
    `java-library`
    jacoco
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
}

dependencies {
    implementation(projects.common)
    compileOnly(libs.ignition.common)
    compileOnly(libs.ignition.gateway.api)
    compileOnly(libs.ignition.driver.api)
    compileOnly(libs.perspective.common)
    compileOnly(libs.perspective.gateway)

    // HTTP client for ONVIF communication.
    //
    // slf4j-api is EXCLUDED deliberately. httpclient5 declares it as a compile
    // dependency, so without this it gets dragged into the .modl (verified: the
    // first 3.3.0 build shipped slf4j-api-1.7.36.jar, which HttpClient 4 never
    // pulled in). SLF4J is a boundary library under modules/CLAUDE.md and must
    // NEVER be shipped: it is a logging FACADE whose ServiceLoader binding has to
    // resolve to the gateway's own logging backend. A second copy on the module
    // classloader risks binding to nothing, which silently sends this module's
    // logs into a void — the worst possible failure for a driver, because the
    // symptom is "no errors reported" rather than an error.
    // The platform provides slf4j-api at runtime (lib/core/common 2.0.12,
    // lib/core/gateway 1.7.36) and ignition-common supplies it at compile time.
    modlImplementation(libs.httpclient5) {
        exclude(group = "org.slf4j", module = "slf4j-api")
    }
    modlImplementation(libs.httpcore5) {
        exclude(group = "org.slf4j", module = "slf4j-api")
    }
    // httpclient5 pulls httpcore5-h2 transitively at its own (older) core version;
    // declare it at the same version as httpcore5 so the two core jars never diverge.
    modlImplementation(libs.httpcore5.h2) {
        exclude(group = "org.slf4j", module = "slf4j-api")
    }

    // Gson is no longer shipped: its only user, the API-key store, was removed in 4.0.0.

    // Jakarta Servlet API (provided by Ignition 8.3)
    compileOnly(libs.jakarta.servlet)

    // Include web-ui component bundle
    modlImplementation(projects.webUi)

    // Make Ignition gateway + driver APIs available during test compilation and runtime.
    // Required because mocked classes (ONVIFDeviceExtensionPoint, GenericCameraExtensionPoint)
    // extend DeviceExtensionPoint from driver-api, and Mockito resolves the full class hierarchy
    // at test runtime even when the mock value is never dereferenced.
    testCompileOnly(libs.ignition.gateway.api)
    testRuntimeOnly(libs.ignition.gateway.api)
    testCompileOnly(libs.ignition.driver.api)
    testRuntimeOnly(libs.ignition.driver.api)
    // CameraComponentDelegateTest drives the Perspective component delegate against mocks.
    testCompileOnly(libs.perspective.common)
    testRuntimeOnly(libs.perspective.common)
    testCompileOnly(libs.perspective.gateway)
    testRuntimeOnly(libs.perspective.gateway)

    // Test dependencies
    testImplementation(libs.junit.jupiter.api)
    testImplementation(libs.junit.jupiter.params)
    testRuntimeOnly(libs.junit.jupiter.engine)
    // Pin a launcher that matches Jupiter rather than relying on the one Gradle
    // supplies (Gradle 8.10.2's was too old for Jupiter >=5.12: "OutputDirectoryCreator
    // not available; probably due to unaligned versions").
    testRuntimeOnly(libs.junit.platform.launcher)

    // Mockito for mocking
    testImplementation(libs.mockito.core)
    testImplementation(libs.mockito.junit.jupiter)

    // AssertJ for fluent assertions
    testImplementation(libs.assertj.core)

    // SLF4J for test logging
    testImplementation(libs.slf4j.api)
    testRuntimeOnly(libs.slf4j.simple)

    // GatewayLogHandlerTest reads a real system_logs.idb-shaped SQLite file (the gateway ships
    // the driver at run time, so the module itself does not).
    testImplementation(libs.sqlite.jdbc)
}

// ── Bundled streaming binaries (go2rtc + ffmpeg) ─────────────────────────────
// Every binary the module ships is pinned to a named version and its SHA-256.
// A download that fails, or whose digest does not match, FAILS THE BUILD: the
// module is meant to work air-gapped, so a release without these files is a
// broken release, and a file that is not the one we reviewed must never ship.
//
// Where the digests come from (looked up 23/12/2026, re-check on every bump):
//   go2rtc 1.11.0  - GitHub release v1.11.0 (the release GitHub marks Latest).
//                    The release publishes no checksum file; the digests below
//                    were taken from the release assets over TLS.
//   ffmpeg 7.0.2   - johnvansickle.com static GPL builds, byte for byte (the
//                    extracted binaries hash e7e7fb30... and 6bb182d0..., the
//                    same files the johnvansickle 7.0.2 tarballs hold), fetched
//                    from the imageio-ffmpeg 0.6.0 Linux wheels on PyPI
//                    (24/12/2026). johnvansickle.com intermittently answers
//                    with an HTML bot-check page instead of the tarball, which
//                    broke clean builds; PyPI files never change once uploaded,
//                    and the wheel SHA-256 below is the one PyPI publishes.
//   ffmpeg 9.1     - gyan.dev "essentials" GPL build for Windows, from the
//                    GyanD/codexffmpeg GitHub release 9.1; matches the SHA-256
//                    gyan.dev publishes beside the file.
// Licences and the GPL source offer for these binaries: THIRD-PARTY-LICENSES.md.
val go2rtcVersion = "1.11.0"
val ffmpegLinuxVersion = "7.0.2"
val ffmpegWindowsVersion = "9.1"

// Binary caches live OUTSIDE build/ deliberately (31/07/2026): they are large and
// slow to fetch, and while they lived under build/ every `clean` re-downloaded
// them, which made clean builds expensive enough to skip — the habit that once
// let a release ship without ffmpeg. Keyed by version so a bump fetches afresh.
val binaryCacheRoot = layout.projectDirectory.dir("../.binary-cache")
val go2rtcCacheDir = binaryCacheRoot.dir("go2rtc-$go2rtcVersion")
val ffmpegCacheDir = binaryCacheRoot.dir("ffmpeg-$ffmpegLinuxVersion-$ffmpegWindowsVersion")

/** One pinned download: where from, its SHA-256, and how to turn it into the shipped file. */
data class PinnedBinary(val shipped: String, val url: String, val sha256: String, val extract: String?,
                        /** SHA-256 of the file as shipped (after extraction): the cache is checked against it. */
                        val shippedSha256: String)

val go2rtcBinaries = listOf(
    PinnedBinary("go2rtc_linux_amd64",
        "https://github.com/AlexxIT/go2rtc/releases/download/v$go2rtcVersion/go2rtc_linux_amd64",
        "1929e3f41bbb9dae76e0180a25271f019c66e291aef316e225fd044fbb51686c", null,
        "1929e3f41bbb9dae76e0180a25271f019c66e291aef316e225fd044fbb51686c"),
    PinnedBinary("go2rtc_linux_arm64",
        "https://github.com/AlexxIT/go2rtc/releases/download/v$go2rtcVersion/go2rtc_linux_arm64",
        "876cb62cd9140e8bb21db02b4539d44aed5b565bc24996cb94f8b9e87ea035f0", null,
        "876cb62cd9140e8bb21db02b4539d44aed5b565bc24996cb94f8b9e87ea035f0"),
    PinnedBinary("go2rtc_windows_amd64.exe",
        "https://github.com/AlexxIT/go2rtc/releases/download/v$go2rtcVersion/go2rtc_win64.zip",
        "581e7d4974df534c6412bde40b60feca5ac26f38a0491b5be879e8b680626668", "go2rtc_windows_amd64.exe",
        "f2a9ab0f10f6e2fc998e320fda15d01edf5b3c66a5f834371e683c1d9bc899ba"),
)
val ffmpegBinaries = listOf(
    PinnedBinary("ffmpeg_linux_amd64",
        "https://files.pythonhosted.org/packages/a0/2d/43c8522a2038e9d0e7dbdf3a61195ecc31ca576fb1527a528c877e87d973/imageio_ffmpeg-0.6.0-py3-none-manylinux2014_x86_64.whl",
        "c7e46fcec401dd990405049d2e2f475e2b397779df2519b544b8aab515195282",
        "ffmpeg-linux-x86_64-v$ffmpegLinuxVersion",
        "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99"),
    PinnedBinary("ffmpeg_linux_arm64",
        "https://files.pythonhosted.org/packages/33/e7/1925bfbc563c39c1d2e82501d8372734a5c725e53ac3b31b4c2d081e895b/imageio_ffmpeg-0.6.0-py3-none-manylinux2014_aarch64.whl",
        "1d47bebd83d2c5fc770720d211855f208af8a596c82d17730aa51e815cdee6dc",
        "ffmpeg-linux-aarch64-v$ffmpegLinuxVersion",
        "6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce"),
    PinnedBinary("ffmpeg_windows_amd64.exe",
        "https://github.com/GyanD/codexffmpeg/releases/download/$ffmpegWindowsVersion/ffmpeg-$ffmpegWindowsVersion-essentials_build.zip",
        "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd", "ffmpeg.exe",
        "ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07"),
)

fun sha256Of(f: File): String {
    val md = MessageDigest.getInstance("SHA-256")
    f.inputStream().use { input ->
        val buf = ByteArray(1 shl 16)
        while (true) { val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n) }
    }
    return md.digest().joinToString("") { "%02x".format(it) }
}

/**
 * Fails with a "download blocked" message when [archive] is not the kind of file [b] names
 * (a zip/wheel, an xz tarball, or an ELF/PE executable) but an HTML or other text page: a
 * mirror's bot check or a captive portal answers 200 with a page, which would otherwise be
 * reported as a bare checksum mismatch.
 */
fun checkLooksLikeArchive(b: PinnedBinary, archive: File) {
    val head = ByteArray(512)
    val n = archive.inputStream().use { it.read(head) }.coerceAtLeast(0)
    fun startsWith(vararg magic: Int) = n >= magic.size && magic.indices.all { (head[it].toInt() and 0xff) == magic[it] }
    val name = archive.name
    val ok = when {
        name.endsWith(".zip") || name.endsWith(".whl") -> startsWith(0x50, 0x4b, 0x03, 0x04)
        name.endsWith(".tar.xz") -> startsWith(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)
        name.endsWith(".exe") -> startsWith(0x4d, 0x5a)
        else -> startsWith(0x7f, 0x45, 0x4c, 0x46) || startsWith(0x4d, 0x5a)
    }
    if (ok) return
    val text = String(head, 0, n, Charsets.ISO_8859_1)
    val looksHtml = Regex("(?i)<!doctype html|<html|<head|<body|<script").containsMatchIn(text)
    throw GradleException("Download blocked for ${b.shipped}: ${b.url} answered with " +
        (if (looksHtml) "an HTML page (a bot check, login or captive portal?)" else "something that is not the expected archive") +
        " instead of the pinned file ($n bytes read, starting \"${text.take(80).replace(Regex("\\s+"), " ")}\"). " +
        "Nothing was bundled; retry from a network that reaches the host directly.")
}

/**
 * Downloads, verifies and unpacks one pinned binary into [outDir]/[sub]/[PinnedBinary.shipped].
 * Throws (failing the build) on any download error or digest mismatch, and never leaves a
 * half-written file at the shipped path, so a failed run is retried by the next build.
 */
fun fetchPinned(b: PinnedBinary, outDir: File, sub: String) {
    val target = File(outDir, "$sub/${b.shipped}")
    // A cached file is used only if it is still exactly the reviewed one; anything else in the
    // cache (corrupted, replaced) is thrown away and fetched again.
    if (target.isFile) {
        if (sha256Of(target).equals(b.shippedSha256, ignoreCase = true)) return
        logger.warn("Cached ${b.shipped} does not match its pinned SHA-256; downloading it again")
        target.delete()
    }
    target.parentFile.mkdirs()
    val work = File(outDir, "tmp-${b.shipped}").apply { deleteRecursively(); mkdirs() }
    try {
        val archive = File(work, b.url.substringAfterLast('/'))
        try {
            ant.invokeMethod("get", mapOf("src" to b.url, "dest" to archive, "maxtime" to "1800"))
        } catch (e: Exception) {
            throw GradleException("Download failed for ${b.shipped} from ${b.url}: ${e.message}", e)
        }
        checkLooksLikeArchive(b, archive)
        val got = sha256Of(archive)
        if (!got.equals(b.sha256, ignoreCase = true)) {
            throw GradleException("SHA-256 mismatch for ${b.url}\n  expected ${b.sha256}\n  got      $got\n" +
                "Refusing to bundle a binary that is not the reviewed one.")
        }
        val produced: File = when {
            b.extract == null -> archive
            archive.name.endsWith(".zip") || archive.name.endsWith(".whl") -> {
                ant.invokeMethod("unzip", mapOf("src" to archive, "dest" to work))
                work.walkTopDown().firstOrNull { it.isFile && it.name == b.extract }
                    ?: throw GradleException("${b.extract} not found inside ${archive.name}")
            }
            else -> {
                providers.exec {
                    commandLine("tar", "-xf", archive.absolutePath, "-C", work.absolutePath)
                }.result.get().assertNormalExitValue()
                work.walkTopDown().firstOrNull { it.isFile && it.name == b.extract }
                    ?: throw GradleException("${b.extract} not found inside ${archive.name}")
            }
        }
        val shippedGot = sha256Of(produced)
        if (!shippedGot.equals(b.shippedSha256, ignoreCase = true)) {
            throw GradleException("SHA-256 mismatch for ${b.shipped} extracted from ${b.url}\n  expected ${b.shippedSha256}\n  got      $shippedGot")
        }
        val partial = File(target.parentFile, target.name + ".part")
        produced.copyTo(partial, overwrite = true)
        partial.setExecutable(true)
        if (!partial.renameTo(target)) throw GradleException("Could not move ${partial} into place")
        logger.lifecycle("Bundled ${b.shipped} (sha256 ${b.sha256.take(12)}…)")
    } finally {
        work.deleteRecursively()
    }
}

val downloadGo2Rtc = tasks.register("downloadGo2Rtc") {
    description = "Downloads the pinned go2rtc binaries and verifies their SHA-256"
    group = "build"
    // The pins are the inputs, so changing a version or digest re-runs the task.
    inputs.property("pins", go2rtcBinaries.map { "${it.url}@${it.sha256}" })
    outputs.dir(go2rtcCacheDir)
    // Never trust Gradle's up-to-date check for these: fetchPinned re-hashes the cache each build.
    outputs.upToDateWhen { false }
    doLast { go2rtcBinaries.forEach { fetchPinned(it, go2rtcCacheDir.asFile, "go2rtc") } }
}

val downloadFfmpeg = tasks.register("downloadFfmpeg") {
    description = "Downloads the pinned static ffmpeg binaries and verifies their SHA-256"
    group = "build"
    inputs.property("pins", ffmpegBinaries.map { "${it.url}@${it.sha256}" })
    outputs.dir(ffmpegCacheDir)
    outputs.upToDateWhen { false }
    doLast { ffmpegBinaries.forEach { fetchPinned(it, ffmpegCacheDir.asFile, "ffmpeg") } }
}

// Add go2rtc and ffmpeg binaries to resources when download tasks run
sourceSets {
    main {
        resources {
            // downloadGo2Rtc fills .binary-cache/go2rtc-<ver>/go2rtc/, so the
            // binaries land on the classpath at go2rtc/go2rtc_linux_amd64 etc.
            srcDir(go2rtcCacheDir)

            // downloadFfmpeg fills .binary-cache/ffmpeg-<vers>/ffmpeg/, so the
            // binaries land on the classpath at ffmpeg/ffmpeg_linux_amd64 etc.
            srcDir(ffmpegCacheDir)

            // Include web-ui webpack output (perspective.js, connectionBrowser.js) in gateway.jar
            // so they're served via getMountedResourceFolder() at /res/camera-driver/*
            srcDir(project(":web-ui").layout.buildDirectory.dir("generated-resources"))
        }
    }
}

tasks.named<ProcessResources>("processResources") {
    dependsOn(downloadGo2Rtc, downloadFfmpeg)
    // The GPL and MIT texts must travel with the binaries they cover.
    from(rootProject.file("licenses")) { into("licenses") }
    from(rootProject.file("THIRD-PARTY-LICENSES.md")) { into("licenses") }
    // Inject the Gradle project version into module.properties at build time.
    // Single source of truth: build.gradle.kts → module.properties → CameraModuleHook
    filesMatching("module.properties") {
        expand(mapOf("moduleVersion" to rootProject.version))
    }
}

tasks.test {
    useJUnitPlatform()
    testLogging {
        events("passed", "skipped", "failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
        showStandardStreams = false
    }
    finalizedBy(tasks.jacocoTestReport)
}

jacoco {
    toolVersion = "0.8.16"
}

tasks.jacocoTestReport {
    dependsOn(tasks.test)
    reports {
        xml.required.set(true)
        html.required.set(true)
        csv.required.set(false)
    }
}

tasks.jacocoTestCoverageVerification {
    dependsOn(tasks.jacocoTestReport)
    violationRules {
        rule {
            limit {
                // Coverage floor — set to current measured value minus 1% so any
                // regression beyond that 1% headroom fails the build. Real instruction
                // coverage (per persisted JaCoCo XML at the time of writing) is ~15%.
                minimum = "0.14".toBigDecimal()
            }
        }
    }
}

tasks.named("check") {
    dependsOn(tasks.jacocoTestCoverageVerification)
}

// The "Download blocked" guard, tested for real: fetchPinned is pointed at a loopback HTTP
// server that answers 200 with a bot-check HTML page, then with plain text, then with a real
// zip. The first two must fail with "Download blocked" and leave nothing at the shipped path
// (no checksum-mismatch message); the zip is the control that the server and fetch path work.
val testDownloadGuard = tasks.register("testDownloadGuard") {
    description = "Checks that fetchPinned refuses an HTML or text answer with a 'Download blocked' message"
    group = "verification"
    val workDir = layout.buildDirectory.dir("download-guard-test")
    outputs.upToDateWhen { false }
    doLast {
        val zipBytes = ByteArrayOutputStream().also { bos ->
            ZipOutputStream(bos).use { z ->
                z.putNextEntry(ZipEntry("bin/tool"))
                z.write("#!/bin/sh\necho ok\n".toByteArray())
                z.closeEntry()
            }
        }.toByteArray()
        val toolSha = MessageDigest.getInstance("SHA-256").digest("#!/bin/sh\necho ok\n".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val zipSha = MessageDigest.getInstance("SHA-256").digest(zipBytes).joinToString("") { "%02x".format(it) }
        val pages = mapOf(
            "/bot/tool.whl" to "<!DOCTYPE html><html><head><title>Just a moment</title></head><body>Please wait while your request is being verified</body></html>".toByteArray(),
            "/text/tool.tar.xz" to "Service temporarily unavailable, try again later\n".toByteArray(),
            "/real/tool.zip" to zipBytes,
        )
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { ex ->
            val body = pages[ex.requestURI.path]
            if (body == null) { ex.sendResponseHeaders(404, -1) } else {
                ex.sendResponseHeaders(200, body.size.toLong()); ex.responseBody.use { it.write(body) }
            }
            ex.close()
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}"
            val out = workDir.get().asFile.apply { deleteRecursively(); mkdirs() }
            fun pin(path: String, sha: String) = PinnedBinary("tool", base + path, sha, "tool", toolSha)
            for ((path, expect) in listOf("/bot/tool.whl" to "an HTML page", "/text/tool.tar.xz" to "not the expected archive")) {
                val msg = try { fetchPinned(pin(path, "0".repeat(64)), out, "g"); null } catch (e: GradleException) { e.message ?: "" }
                    ?: throw GradleException("testDownloadGuard: $path was accepted")
                if (!msg.startsWith("Download blocked for tool: $base$path answered with") || !msg.contains(expect) || msg.contains("SHA-256 mismatch")) {
                    throw GradleException("testDownloadGuard: wrong failure for $path: $msg")
                }
                if (File(out, "g/tool").exists() || File(out, "g/tool.part").exists()) throw GradleException("testDownloadGuard: $path left a file at the shipped path")
            }
            fetchPinned(pin("/real/tool.zip", zipSha), out, "g")
            if (!File(out, "g/tool").isFile) throw GradleException("testDownloadGuard: the control zip was not unpacked")
            logger.lifecycle("testDownloadGuard: HTML and text answers blocked, control zip unpacked")
        } finally {
            server.stop(0)
        }
    }
}

// Part of `./gradlew test` (the junit suite in docs/TESTING.md), so also of build and check.
tasks.named("test") {
    dependsOn(testDownloadGuard)
}
