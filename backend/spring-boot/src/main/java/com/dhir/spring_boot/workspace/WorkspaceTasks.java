package com.dhir.spring_boot.workspace;

import jakarta.servlet.http.HttpServletRequest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/workspace/tasks")
class WorkspaceTasks {
    record Submission(UUID id, String capability, String task, String input) {}
    record Summary(long sequence, String id, String title, String state, long createdMs, long updatedMs) {}
    record Question(UUID id, String question) {}
    record Update(String id, String question, String answer, long createdMs) {}
    record Detail(Summary summary, String capability, String task, String input, JsonNode result,
                  String error, List<Update> updates) {}
    private static final Set<String> CAPABILITIES = Set.of("AUTO","TEXT","CODE","IMAGE","HEALTHCARE");
    private static final String SUMMARY = "sequence_no,id,title,state,created_ms,updated_ms";
    private final JdbcClient db;
    private final ObjectMapper json;

    WorkspaceTasks(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    private static ResponseStatusException invalid(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
    private static ResponseStatusException conflict() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "This submission ID already has different content.");
    }
    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Task not found.");
    }
    private static Summary summary(ResultSet rs, int row) throws SQLException {
        return new Summary(rs.getLong("sequence_no"),rs.getString("id"),rs.getString("title"),
                rs.getString("state"),rs.getLong("created_ms"),rs.getLong("updated_ms"));
    }
    private static Update update(ResultSet rs, int row) throws SQLException {
        return new Update(rs.getString("id"),rs.getString("question"),rs.getString("answer"),rs.getLong("created_ms"));
    }

    private static boolean image(String capability, String task, String input) {
        String prefix = input.stripLeading();
        return capability.equals("IMAGE") || capability.equals("HEALTHCARE") || prefix.startsWith("data:image/")
                || prefix.startsWith("iVBORw0KGgo") || prefix.startsWith("/9j/")
                || "image-classification".equals(task) || "chest-xray".equals(task);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Transactional
    public Summary submit(@RequestBody Submission body, HttpServletRequest request) {
        String owner = WorkspaceAccounts.owner(request);
        String capability = body.capability() == null ? "AUTO" : body.capability().strip().toUpperCase(Locale.ROOT);
        String input = body.input();
        String task = body.task();
        if (body.id() == null || !CAPABILITIES.contains(capability) || input == null || input.isBlank()
                || input.indexOf(0) >= 0 || (task != null && (task.length() > 64 || task.indexOf(0) >= 0)))
            throw invalid("A task ID, valid capability and input are required.");
        boolean isImage = image(capability, task, input);
        boolean acceptsImage = capability.equals("AUTO") || capability.equals("IMAGE") || capability.equals("HEALTHCARE");
        if (input.length() > (isImage && acceptsImage ? 7_000_000 : 10_000)) throw invalid("Input is too large.");
        String id = body.id().toString();
        db.sql("SELECT username FROM workspace_accounts WHERE username=? FOR UPDATE").param(owner).query(String.class).single();
        var existing = db.sql("SELECT "+SUMMARY+",capability,task_hint,input_text FROM workspace_tasks WHERE owner_id=? AND id=?")
                .params(owner,id).query((rs,n)->{
                    if (!capability.equals(rs.getString("capability")) || !java.util.Objects.equals(task,rs.getString("task_hint"))
                            || !input.equals(rs.getString("input_text"))) throw conflict();
                    return summary(rs,n);
                }).optional();
        if (existing.isPresent()) return existing.get();
        if (db.sql("SELECT COUNT(*) FROM workspace_tasks WHERE owner_id=? AND state IN ('QUEUED','RUNNING')")
                .param(owner).query(Long.class).single() >= 20)
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Wait for an active task to finish.");
        String title = isImage ? "Image upload" : input.strip().replaceAll("\\s+", " ");
        int titleEnd = title.offsetByCodePoints(0, Math.min(90, title.codePointCount(0,title.length())));
        long now = System.currentTimeMillis();
        db.sql("INSERT INTO workspace_tasks(owner_id,id,capability,task_hint,input_text,title,state,created_ms,updated_ms) VALUES (?,?,?,?,?,?,'QUEUED',?,?)")
                .params(owner,id,capability,task,input,title.substring(0,titleEnd),now,now).update();
        return db.sql("SELECT "+SUMMARY+" FROM workspace_tasks WHERE owner_id=? AND id=?")
                .params(owner,id).query(WorkspaceTasks::summary).single();
    }

    @GetMapping
    public List<Summary> list(@RequestParam(defaultValue="9223372036854775807") long before, HttpServletRequest req) {
        return db.sql("SELECT "+SUMMARY+" FROM workspace_tasks WHERE owner_id=? AND sequence_no<? ORDER BY sequence_no DESC LIMIT 50")
                .params(WorkspaceAccounts.owner(req),before).query(WorkspaceTasks::summary).list();
    }

    @GetMapping("/{id}")
    @Transactional(readOnly=true)
    public Detail detail(@PathVariable UUID id, HttpServletRequest req) {
        String owner = WorkspaceAccounts.owner(req);
        var row = db.sql("SELECT "+SUMMARY+",capability,task_hint,input_text,result_json,error_message FROM workspace_tasks WHERE owner_id=? AND id=?")
                .params(owner,id.toString()).query((rs,n)->{
                    String capability = rs.getString("capability"), task = rs.getString("task_hint"), input = rs.getString("input_text");
                    String result = rs.getString("result_json");
                    return new Detail(summary(rs,n),capability,task,image(capability,task,input) ? "Image upload" : input,
                            result==null ? null : json.readTree(result),rs.getString("error_message"),List.of());
                }).optional().orElseThrow(WorkspaceTasks::missing);
        var history = db.sql("SELECT id,question,answer,created_ms FROM workspace_updates WHERE owner_id=? AND task_id=? ORDER BY sequence_no")
                .params(owner,id.toString()).query(WorkspaceTasks::update).list();
        return new Detail(row.summary(),row.capability(),row.task(),row.input(),row.result(),row.error(),history);
    }

    @PostMapping("/{id}/updates")
    @Transactional
    public Update ask(@PathVariable UUID id, @RequestBody Question body, HttpServletRequest req) {
        String owner = WorkspaceAccounts.owner(req);
        if (body.id()==null || body.question()==null || body.question().isBlank() || body.question().length()>500
                || body.question().indexOf(0)>=0)
            throw invalid("Provide a question up to 500 characters and its ID.");
        String question = body.question().strip();
        String answer = db.sql("SELECT state,result_json,error_message FROM workspace_tasks WHERE owner_id=? AND id=? FOR UPDATE")
                .params(owner,id.toString()).query((rs,n)->switch(rs.getString("state")) {
                    case "QUEUED" -> "Your task is queued and waiting for a worker.";
                    case "RUNNING" -> "Your task is running. The result will appear here when it finishes.";
                    case "FAILED" -> "Your task failed. " + rs.getString("error_message");
                    case "SUCCEEDED" -> {
                        var result = json.readTree(rs.getString("result_json"));
                        String label = result.path("prediction").path("label").asText();
                        yield "Your task finished. The model returned " + label + "."
                                + (result.path("researchOnly").asBoolean(false) ? " Research use only." : "");
                    }
                    default -> throw new IllegalStateException("Unknown task state");
                }).optional().orElseThrow(WorkspaceTasks::missing);
        var prior = db.sql("SELECT id,question,answer,created_ms FROM workspace_updates WHERE owner_id=? AND task_id=? AND id=?")
                .params(owner,id.toString(),body.id().toString()).query(WorkspaceTasks::update).optional();
        if (prior.isPresent()) {
            if (!prior.get().question().equals(question)) throw conflict();
            return prior.get();
        }
        long now = System.currentTimeMillis();
        db.sql("INSERT INTO workspace_updates(owner_id,task_id,id,question,answer,created_ms) VALUES (?,?,?,?,?,?)")
                .params(owner,id.toString(),body.id().toString(),question,answer,now).update();
        return new Update(body.id().toString(),question,answer,now);
    }
}
