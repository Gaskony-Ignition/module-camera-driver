# Camera Driver 4.0.0: independent review 13

Candidate: `cloud/camera-4.0.0` at `00fcbfbb4c6f2d01bfa73493e026697495e73219`. Previous review:
review 12 (`docs/reviews/review-12.md` on `cloud/review-camera-12`), FAIL on one finding: `javac`
had no source encoding. Commit since: `00fcbfb` (4 lines in `build.gradle.kts`). Independent
scheduled review in a cloud sandbox, 25/12/2026, no signing key and no Designer. I did not write
this code and changed none of it.

Verdict: PASS

The fix covers every Gradle project that compiles Java. With `LANG` and `LC_ALL` unset,
`./gradlew clean build` passes: JUnit 545/545, Vitest 60/60. The built `AddressSpaceBuilder.class`
holds no `EF BF BD`. With the encoding lines taken out, the same command on the same JDK fails
`CredentialUtilTest`, and 12 replacement bytes appear in the class. One minor finding outside the
module build (finding 1) does not block the release.

## Review-12 finding

| R12 # | Finding | Status | Evidence (this review) |
|---|---|---|---|
| 1 | Java sources compiled in the builder's locale, not UTF-8 | **Fixed** | `build.gradle.kts:72-74` sets `options.encoding = "UTF-8"` on every `JavaCompile` and `Javadoc` task inside `subprojects { plugins.withType<JavaPlugin> { ... } }`. The runs below prove it, including the break-check. |

## Coverage of the fix

- `settings.gradle.kts:30` includes `:common`, `:designer`, `:gateway`, `:web-ui`. Each one's own
  `build.gradle.kts` applies `java` (with a Java 17 toolchain), so the `plugins.withType<JavaPlugin>`
  hook configures all four. The root project has no Java sources. The rule covers both main and
  test compiles, because `tasks.withType<JavaCompile>()` matches `compileJava` and `compileTestJava`.
- No project's own build file overrides it: `grep -rn 'encoding\|compilerArgs\|-encoding\|JavaCompile'`
  over every `*.kts` finds only `build.gradle.kts:73-74`.
- Non-ASCII text is in 17 main sources and in the test sources of `common` and `gateway`. All of
  them are compiled by Gradle.

## Findings

1. **Minor, non-blocking (test harness): `tests/designer.js:277` compiles
   `tests/designer-probe/Probe.java` with plain `javac --release 17` and no `-encoding`.**
   `Probe.java` has box-drawing characters in comments (lines 140, 172, 259). With no locale, JDK 17
   `javac` rejects an unmappable character even in a comment: a 4-line file with an em dash in a
   comment, built here with `env -u LANG -u LC_ALL /usr/lib/jvm/java-17-openjdk-amd64/bin/javac`,
   gives "error: unmappable character (0xE2) for encoding US-ASCII" and exits 1. So the `designer`
   suite would stop at `buildProbe()` on a builder with no UTF-8 locale. That failure is loud
   (`run()` throws on non-zero exit, `tests/designer.js:67-68`), and nothing from it ships in the
   module. Suggested fix: add `'-encoding', 'UTF-8'` to that `javac` call. `tests/fixture-data/GlobalPropsGen.java`
   is all ASCII.

## Runs (at `00fcbfb`, in this sandbox, one run each, no retries)

Every Gradle run used `env -u LANG -u LC_ALL -u LC_CTYPE ./gradlew ... --no-daemon`. `locale`
reports `LC_CTYPE="POSIX"`.

**Which JDK runs Gradle matters.** The sandbox's default `JAVA_HOME` is JDK 21. Since JEP 400 (JDK 18),
JDK 21 defaults `file.encoding` to UTF-8, and Gradle passes that default on to its compiler and
test workers. So on JDK 21 the break-check *passes* even without the fix: `clean build`
successful, 545/545, 0 replacement bytes. That run proves nothing either way. Review 12's
failure needs Gradle on JDK 17. The runs that count were therefore made with
`JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64` (OpenJDK 17.0.21.1 from apt) first on `PATH`.

| Run | Result | JUnit | `EF BF BD` in `AddressSpaceBuilder.class` |
|---|---|---|---|
| Fix in place, Gradle on JDK 17 | **BUILD SUCCESSFUL**, exit 0 | **545/545**, 0 failed, 0 skipped | **0** (4 em dashes `E2 80 94` present) |
| Break-check: the 3 encoding lines removed, Gradle on JDK 17, `--continue` | **BUILD FAILED**, exit 1, `:gateway:test FAILED` | 544/545: `CredentialUtilTest.testEmbedCredentials_ReservedCharactersArePercentEncoded`, expected `...%25%C3%A9@...` | **12** (each em dash read as 3 replacement characters), plus 281 "unmappable character for encoding US-ASCII" lines from `javac` |
| Fix in place, Gradle on JDK 21 (sandbox default) | BUILD SUCCESSFUL | 545/545 | 0 |
| Break-check, Gradle on JDK 21 | BUILD SUCCESSFUL (does not reproduce; see above) | 545/545 | 0 |

After the break-check I ran `git checkout build.gradle.kts`. `git status` was clean before
the JDK 17 fix run.

- **Vitest** (`:web-ui:frontendTest`, `vitest run`, inside the JDK 17 fix build): **60/60** in 9 files.
- Checkstyle and SpotBugs ran in the same build and were clean. The unsigned
  `CameraDriver-4.0.0.unsigned.modl` was built, and no `.class` in any of its jars holds `EF BF BD`.

## Test gate

`bash ../workspace-ignition/modules/test-gate.sh .` exits 1 with exactly 13 lines, each
"suite '<name>' has not passed for 00fcbfbb4c6f: run it through test-mark.sh" (connection-browser,
designer, devices, harness, junit, listeners, opc, perspective, real2027, refusal2027, refusal83,
security, vitest). Nothing else.

## README gate

`git fetch --tags origin && bash ../workspace-ignition/modules/readme-gate.sh .`: exit 0, comparing
against `v3.3.4`; every check passed. `CHANGELOG.md:10` has `## [4.0.0] - 2026-12-25`.

## Sandbox set-up (not committed)

- A `~/.gradle/init.d` script puts `https://maven-central.storage-download.googleapis.com/maven2/`
  first in `pluginManagement` and `dependencyResolutionManagement` (in `beforeSettings`) and removes
  `repo.maven.apache.org` once settings are read. It also excludes `com.inductiveautomation*` from
  the Gradle Plugin Portal. Without that, the portal redirects `module-signer:0.0.1.ia` to
  `repo.maven.apache.org` (429) before IA's Nexus is tried.
- OpenJDK 17 from apt.

## Not done

- Signed runs and `test-mark`: no signing key here.
- The real-gateway suites, `refusal83`/`refusal2027` and `designer`: not part of this review's runs.
