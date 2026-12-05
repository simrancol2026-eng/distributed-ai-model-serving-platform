package com.dhir.spring_boot.workspace;

import com.dhir.spring_boot.inference.InferenceController;
import com.dhir.spring_boot.inference.InferenceDtos.*;
import java.time.Duration;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import tools.jackson.databind.ObjectMapper;

@Configuration(proxyBeanMethods=false)
@EnableScheduling
@ConditionalOnProperty(name="workspace.runner.enabled", havingValue="true", matchIfMissing=true)
class WorkspaceRunner {
    private record Job(long sequence, String capability, String task, String input) {}
    private static final String READY = "(state='QUEUED' OR (state='RUNNING' AND updated_ms<?))";
    private final JdbcClient db;
    private final InferenceController inference;
    private final ObjectMapper json;

    WorkspaceRunner(JdbcClient db, InferenceController inference, ObjectMapper json) {
        this.db = db;
        this.inference = inference;
        this.json = json;
    }

    @Scheduled(fixedDelayString="${workspace.runner.delay-ms:1000}", initialDelayString="${workspace.runner.delay-ms:1000}")
    public void dispatch() {
        long now = System.currentTimeMillis();
        long expired = now - Duration.ofMinutes(10).toMillis();
        db.sql("UPDATE workspace_tasks SET state='FAILED',error_message='The worker was interrupted repeatedly.',claim_token=NULL,updated_ms=? WHERE state='RUNNING' AND attempts>=3 AND updated_ms<?")
                .params(now,expired).update();
        var next = db.sql("SELECT sequence_no FROM workspace_tasks WHERE "+READY+" AND attempts<3 ORDER BY sequence_no LIMIT 1")
                .param(expired).query(Long.class).optional();
        if (next.isEmpty()) return;
        long sequence = next.get();
        String token = UUID.randomUUID().toString();
        int claimed = db.sql("UPDATE workspace_tasks SET state='RUNNING',claim_token=?,updated_ms=?,attempts=attempts+1 WHERE sequence_no=? AND "+READY+" AND attempts<3")
                .params(token,now,sequence,expired).update();
        if (claimed==0) return;
        var job = db.sql("SELECT sequence_no,capability,task_hint,input_text FROM workspace_tasks WHERE sequence_no=? AND claim_token=?")
                .params(sequence,token).query((rs,n)->new Job(rs.getLong(1),rs.getString(2),rs.getString(3),rs.getString(4))).optional();
        if (job.isEmpty()) return;
        String result = null, error = null;
        try {
            var task = job.get();
            var response = inference.infer(new InferenceRequest(task.capability(),task.input(),null,null,task.task()));
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() instanceof InferenceResponse success)
                result = json.writeValueAsString(success);
            else if (response.getBody() instanceof ErrorResponse failure) error = failure.message();
            else error = "Inference could not finish.";
        } catch (RuntimeException e) {
            error = "Inference was interrupted before a result was available.";
        }
        db.sql("UPDATE workspace_tasks SET state=?,result_json=?,error_message=?,claim_token=NULL,updated_ms=? WHERE sequence_no=? AND claim_token=?")
                .params(result==null ? "FAILED" : "SUCCEEDED",result,error,System.currentTimeMillis(),sequence,token).update();
    }
}
