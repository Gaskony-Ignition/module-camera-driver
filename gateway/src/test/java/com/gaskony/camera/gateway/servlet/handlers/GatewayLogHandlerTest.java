package com.gaskony.camera.gateway.servlet.handlers;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.ignition.gateway.system.SystemManager;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * GET /logs/gateway against a real SQLite file laid out like Ignition's system_logs.idb
 * (logging_event, event_id INTEGER PRIMARY KEY AUTOINCREMENT). The panel polls with `after`
 * and asks again while hasMore, so with `after` the route must hand out the oldest rows above
 * the cursor first: a burst of more than one page between polls must leave no gap.
 */
class GatewayLogHandlerTest {

    @TempDir Path dir;
    GatewayLogHandler handler;

    @BeforeEach
    void setUp() throws Exception {
        writeLog("2026-12-26 03:43:04");
        GatewayContext context = mock(GatewayContext.class);
        SystemManager systemManager = mock(SystemManager.class);
        when(context.getSystemManager()).thenReturn(systemManager);
        when(systemManager.getLogsDir()).thenReturn(dir.toFile());
        handler = new GatewayLogHandler(context, mock(CameraExtensionPoint.class), mock(Go2RtcManager.class), "4.0.0");
    }

    /** A new system_logs.idb, as the gateway writes one: its logging_sys_info row says when. */
    private void writeLog(String created) throws Exception {
        File db = dir.resolve("system_logs.idb").toFile();
        java.nio.file.Files.deleteIfExists(db.toPath());
        try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + db.getAbsolutePath());
             Statement s = c.createStatement()) {
            s.execute("CREATE TABLE logging_sys_info (version INTEGER, created TEXT)");
            s.execute("INSERT INTO logging_sys_info VALUES (1, '" + created + "')");
            s.execute("CREATE TABLE logging_event (event_id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "
                + "timestmp BIGINT NOT NULL, formatted_message TEXT NOT NULL, logger_name VARCHAR(254) NOT NULL, "
                + "level_string VARCHAR(254) NOT NULL)");
            try (PreparedStatement p = c.prepareStatement(
                    "INSERT INTO logging_event (timestmp, formatted_message, logger_name, level_string) VALUES (?,?,?,?)")) {
                // Ids 1..600: every third row another module's (never handed out).
                for (int i = 1; i <= 600; i++) {
                    p.setLong(1, 1_700_000_000_000L + i);
                    p.setString(2, "line " + i);
                    p.setString(3, i % 3 == 0 ? "com.other.Thing" : "com.gaskony.camera.gateway.device.CameraDevice");
                    p.setString(4, "INFO");
                    p.executeUpdate();
                }
            }
        }
    }

    private JSONObject get(String lines, String after) throws Exception {
        return get(lines, after, mock(HttpServletResponse.class));
    }

    private JSONObject get(String lines, String after, HttpServletResponse res) throws Exception {
        RequestContext rc = mock(RequestContext.class);
        HttpServletRequest req = mock(HttpServletRequest.class);
        StringWriter body = new StringWriter();
        when(rc.getRequest()).thenReturn(req);
        when(req.getParameter("lines")).thenReturn(lines);
        when(req.getParameter("after")).thenReturn(after);
        when(res.getWriter()).thenReturn(new PrintWriter(body, true));
        handler.handleGatewayLogs(rc, res);
        return new JSONObject(body.toString());
    }

    private static List<Long> ids(JSONObject answer) throws Exception {
        JSONArray entries = answer.getJSONArray("entries");
        List<Long> ids = new ArrayList<>();
        for (int i = 0; i < entries.length(); i++) {
            ids.add(entries.getJSONObject(i).getLong("id"));
        }
        return ids;
    }

    private static List<Long> moduleIds(long fromExclusive, long toInclusive) {
        List<Long> ids = new ArrayList<>();
        for (long i = fromExclusive + 1; i <= toInclusive; i++) {
            if (i % 3 != 0) {
                ids.add(i);
            }
        }
        return ids;
    }

    @Test
    void withoutAfter_returnsTheNewestLinesNewestFirst() throws Exception {
        JSONObject a = get("200", null);
        List<Long> expected = moduleIds(300, 600);
        java.util.Collections.reverse(expected);
        assertThat(ids(a)).isEqualTo(expected);
        assertThat(a.getBoolean("hasMore")).isTrue();
    }

    @Test
    void withAfter_returnsTheOldestLinesAboveTheCursorOldestFirst() throws Exception {
        JSONObject a = get("200", "100");
        assertThat(ids(a)).isEqualTo(moduleIds(100, 400));
        assertThat(a.getBoolean("hasMore")).isTrue();
    }

    @Test
    void pagingWithAfterWhileHasMore_getsEveryLineOnce() throws Exception {
        List<Long> got = new ArrayList<>();
        long after = 10;
        boolean more = true;
        while (more) {
            JSONObject a = get("200", Long.toString(after));
            List<Long> page = ids(a);
            got.addAll(page);
            if (!page.isEmpty()) {
                after = page.get(page.size() - 1);
            }
            more = a.getBoolean("hasMore");
        }
        assertThat(got).isEqualTo(moduleIds(10, 600));
    }

    @Test
    void newestId_isTheLargestIdInTheLog_withOrWithoutAfter() throws Exception {
        // 600 is another module's line: the panel compares its cursor with the log's own top.
        assertThat(get("200", null).getLong("newestId")).isEqualTo(600);
        assertThat(get("200", "100").getLong("newestId")).isEqualTo(600);
        // A cursor from a log that has since started again: nothing above it, and newestId below it.
        JSONObject stale = get("200", "5000");
        assertThat(ids(stale)).isEmpty();
        assertThat(stale.getLong("newestId")).isLessThan(5000);
    }

    @Test
    void logCreated_namesTheLog_samePastPruning_otherForANewLogThatPassedTheCursor() throws Exception {
        assertThat(get("200", "100").getString("logCreated")).isEqualTo("2026-12-26 03:43:04");
        // The gateway's maintenance prunes the oldest rows (entryLimit): the same log, the same name.
        try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + dir.resolve("system_logs.idb"));
             Statement s = c.createStatement()) {
            s.execute("DELETE FROM logging_event WHERE event_id <= 300");
        }
        assertThat(get("200", "400").getString("logCreated")).isEqualTo("2026-12-26 03:43:04");
        // Recreated, and grown to 600 again before the poll: newestId (600) is not below a cursor
        // of 400, so only logCreated can say it is another log.
        writeLog("2026-12-26 03:45:55");
        JSONObject a = get("200", "400");
        assertThat(a.getLong("newestId")).isGreaterThan(400);
        assertThat(a.getString("logCreated")).isEqualTo("2026-12-26 03:45:55");
    }

    @Test
    void withoutLoggingSysInfo_noLogCreated_andTheEntriesStillCome() throws Exception {
        try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + dir.resolve("system_logs.idb"));
             Statement s = c.createStatement()) {
            s.execute("DROP TABLE logging_sys_info");
        }
        JSONObject a = get("200", "100");
        assertThat(a.has("logCreated")).isFalse();
        assertThat(ids(a)).isEqualTo(moduleIds(100, 400));
    }

    @Test
    void whenTheLogCannotBeRead_noSuccessAndNoNewestId() throws Exception {
        // The gateway holds the file locked while it writes (SQLITE_BUSY past the driver's busy
        // timeout). A newestId of 0 with success would read as "the log started again" to a panel
        // whose cursor is above 0, and it would throw away the rows it holds.
        try (Connection lock = DriverManager.getConnection("jdbc:sqlite:" + dir.resolve("system_logs.idb"));
             Statement s = lock.createStatement()) {
            s.execute("BEGIN EXCLUSIVE");
            HttpServletResponse res = mock(HttpServletResponse.class);
            JSONObject a = get("200", "100", res);
            assertThat(a.getBoolean("success")).isFalse();
            assertThat(a.has("newestId")).isFalse();
            verify(res).setStatus(503);
            s.execute("ROLLBACK");
        }
        // Once the lock is gone the same request is answered again.
        HttpServletResponse res = mock(HttpServletResponse.class);
        JSONObject ok = get("200", "100", res);
        assertThat(ok.getBoolean("success")).isTrue();
        assertThat(ok.getLong("newestId")).isEqualTo(600);
        verify(res, never()).setStatus(503);
    }
}
