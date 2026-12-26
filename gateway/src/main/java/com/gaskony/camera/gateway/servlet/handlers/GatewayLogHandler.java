package com.gaskony.camera.gateway.servlet.handlers;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import jakarta.servlet.http.HttpServletResponse;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Handles gateway log retrieval from Ignition's system_logs.idb SQLite database.
 * URL: /data/camera-driver/logs/gateway
 */
public class GatewayLogHandler extends BaseHandler {
    private static final int DEFAULT_LOG_LINES = 100;
    private static final int MAX_LOG_LINES = 500;
    private static final String CAMERA_DRIVER_LOGGER_PREFIX = "com.gaskony.camera";

    public GatewayLogHandler(GatewayContext context,
                              CameraExtensionPoint cameraExtensionPoint,
                              Go2RtcManager go2RtcManager,
                              String moduleVersion) {
        super(context, cameraExtensionPoint, go2RtcManager, moduleVersion);
    }

    public Object handleGatewayLogs(RequestContext requestContext, HttpServletResponse response) throws Exception {
        logger.debug("Gateway logs request received");

        try {
            JSONObject result = new JSONObject();

            int maxLines = parseLogLines(requestContext.getRequest().getParameter("lines"));
            // Always this module's own loggers. The gateway log as a whole holds other modules'
            // messages, user names and addresses; this route is not the place to hand it out,
            // whatever moduleOnly says (the parameter is ignored).
            boolean moduleOnly = true;
            long afterEventId = parseAfterEventId(requestContext.getRequest().getParameter("after"));
            Set<String> levelFilter = parseLevelFilter(requestContext.getRequest().getParameter("level"));

            File logDb = findSystemLogsDb();
            if (logDb == null || !logDb.exists() || !logDb.canRead()) {
                result.put("success", false);
                result.put("error", "system_logs.idb not found");
                response.setContentType("application/json");
                response.setStatus(404);
                response.getWriter().write(result.toString());
                return null;
            }

            JSONArray entries = readGatewayLogEntries(logDb, maxLines, moduleOnly, afterEventId, levelFilter);
            // The largest id in the log, any logger. Below a poller's cursor means the log was
            // started again (system_logs.idb recreated: ids begin at 1), and the cursor must go.
            // A read that failed (SQLITE_BUSY while the gateway writes, an I/O error) is no answer
            // at all: a newestId of 0 would tell the panel its log had started again and empty it.
            long newestId = readNewestEventId(logDb);
            if (newestId < 0) {
                result.put("success", false);
                result.put("error", "system_logs.idb could not be read");
                response.setContentType("application/json");
                response.setStatus(503);
                response.getWriter().write(result.toString());
                return null;
            }

            result.put("success", true);
            result.put("entries", entries);
            result.put("hasMore", entries.length() >= maxLines);
            result.put("newestId", newestId);
            // When this log was created (logging_sys_info, one row the gateway writes with a new
            // file). It names the log: pruning leaves it alone, a recreated log has another, so a
            // new log is told apart even once it has grown past the poller's cursor.
            String created = readLogCreated(logDb);
            if (created != null) {
                result.put("logCreated", created);
            }

            response.setContentType("application/json");
            response.getWriter().write(result.toString());

        } catch (Exception e) {
            logger.error("Error retrieving gateway logs", e);
            response.sendError(500, "Internal server error");
        }

        return null;
    }

    private JSONArray readGatewayLogEntries(File logDb, int maxLines, boolean moduleOnly,
                                             long afterEventId, Set<String> levelFilter) {
        JSONArray entries = new JSONArray();
        String url = "jdbc:sqlite:" + logDb.getAbsolutePath();

        StringBuilder sql = new StringBuilder();
        sql.append("SELECT event_id, timestmp, formatted_message, logger_name, level_string ");
        sql.append("FROM logging_event WHERE 1=1 ");

        List<Object> params = new ArrayList<>();

        if (afterEventId > 0) {
            sql.append("AND event_id > ? ");
            params.add(afterEventId);
        }

        if (!levelFilter.isEmpty()) {
            sql.append("AND level_string IN (");
            sql.append(String.join(",", Collections.nCopies(levelFilter.size(), "?")));
            sql.append(") ");
            params.addAll(levelFilter);
        }

        if (moduleOnly) {
            sql.append("AND logger_name LIKE ? ");
            params.add(CAMERA_DRIVER_LOGGER_PREFIX + "%");
        }

        // Without a cursor: the newest lines. With one: the oldest lines above it, oldest first, so
        // a poller that asks again after the last id it got (while hasMore) misses none of a burst.
        sql.append(afterEventId > 0 ? "ORDER BY event_id ASC LIMIT ?" : "ORDER BY event_id DESC LIMIT ?");
        params.add(maxLines);

        try (Connection conn = DriverManager.getConnection(url);
             PreparedStatement stmt = conn.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                Object param = params.get(i);
                if (param instanceof Long) {
                    stmt.setLong(i + 1, (Long) param);
                } else if (param instanceof Integer) {
                    stmt.setInt(i + 1, (Integer) param);
                } else {
                    stmt.setString(i + 1, param.toString());
                }
            }

            try (ResultSet rs = stmt.executeQuery()) {
                List<JSONObject> tempList = new ArrayList<>();
                while (rs.next()) {
                    try {
                        JSONObject entry = new JSONObject();
                        long eventId = rs.getLong("event_id");
                        long timestmp = rs.getLong("timestmp");
                        String message = rs.getString("formatted_message");
                        String loggerName = rs.getString("logger_name");
                        String level = rs.getString("level_string");

                        String source = loggerName;
                        if (loggerName != null && loggerName.contains(".")) {
                            source = loggerName.substring(loggerName.lastIndexOf('.') + 1);
                        }

                        entry.put("id", eventId);
                        entry.put("timestampMs", timestmp);
                        entry.put("level", level);
                        entry.put("source", source);
                        entry.put("logger", loggerName);
                        entry.put("message", message);
                        tempList.add(entry);
                    } catch (Exception e) {
                        logger.debug("Error parsing log entry: {}", e.getMessage());
                    }
                }

                for (JSONObject entry : tempList) {
                    entries.put(entry);
                }
            }
        } catch (SQLException e) {
            logger.error("Error reading from system_logs.idb: {}", e.getMessage());
        }

        return entries;
    }

    /** MAX(event_id) of the log (0 when it is empty), or -1 when it could not be read. */
    private long readNewestEventId(File logDb) {
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + logDb.getAbsolutePath());
             PreparedStatement stmt = conn.prepareStatement("SELECT MAX(event_id) FROM logging_event");
             ResultSet rs = stmt.executeQuery()) {
            return rs.next() ? rs.getLong(1) : 0;
        } catch (SQLException e) {
            logger.error("Error reading from system_logs.idb: {}", e.getMessage());
            return -1;
        }
    }

    private String readLogCreated(File logDb) {
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + logDb.getAbsolutePath());
             PreparedStatement stmt = conn.prepareStatement("SELECT created FROM logging_sys_info ORDER BY rowid LIMIT 1");
             ResultSet rs = stmt.executeQuery()) {
            return rs.next() ? rs.getString(1) : null;
        } catch (SQLException e) {
            // A log without the table (not one Ignition wrote): newestId is all there is.
            logger.debug("No logging_sys_info in system_logs.idb: {}", e.getMessage());
            return null;
        }
    }

    private File findSystemLogsDb() {
        List<File> candidates = new ArrayList<>();

        try {
            File logsDir = this.context.getSystemManager().getLogsDir();
            if (logsDir != null) {
                candidates.add(new File(logsDir, "system_logs.idb"));
            }
        } catch (Exception e) {
            logger.debug("Could not get logsDir from GatewayContext: {}", e.getMessage());
        }

        candidates.add(new File("/usr/local/bin/ignition/logs/system_logs.idb"));
        candidates.add(new File("/var/lib/ignition/logs/system_logs.idb"));
        candidates.add(new File("C:/Program Files/Inductive Automation/Ignition/logs/system_logs.idb"));

        for (File candidate : candidates) {
            if (candidate.exists() && candidate.canRead()) {
                return candidate;
            }
        }
        return null;
    }

    private int parseLogLines(String linesParam) {
        if (linesParam == null || linesParam.isEmpty()) {
            return DEFAULT_LOG_LINES;
        }
        try {
            int lines = Integer.parseInt(linesParam);
            return Math.max(1, Math.min(lines, MAX_LOG_LINES));
        } catch (NumberFormatException e) {
            return DEFAULT_LOG_LINES;
        }
    }

    private long parseAfterEventId(String afterParam) {
        if (afterParam == null || afterParam.isEmpty()) {
            return 0;
        }
        try {
            return Long.parseLong(afterParam);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private Set<String> parseLevelFilter(String levelParam) {
        Set<String> filter = new HashSet<>();
        if (levelParam != null && !levelParam.isEmpty()) {
            for (String level : levelParam.split(",")) {
                String trimmed = level.trim().toUpperCase();
                if (!trimmed.isEmpty()) {
                    filter.add(trimmed);
                }
            }
        }
        return filter;
    }
}
