package com.dhir.spring_boot.workspace;

import static org.junit.jupiter.api.Assertions.*;
import java.net.*;
import java.net.http.*;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT, properties={"workspace.runner.delay-ms=3600000",
        "spring.datasource.url=jdbc:h2:mem:workspace;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"})
class WorkspaceApiTest {
    @Value("${local.server.port}") int port;
    @Autowired WorkspaceRunner runner;
    @Autowired ObjectMapper json;
    HttpClient device() {
        return HttpClient.newBuilder().cookieHandler(new CookieManager(null,CookiePolicy.ACCEPT_ALL)).build();
    }
    HttpResponse<String> call(HttpClient browser, String path, String body) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/api/workspace"+path));
        if (body!=null) req.header("X-Nexus-Workspace","1").header("Content-Type","application/json").POST(BodyPublishers.ofString(body));
        return browser.send(req.build(),BodyHandlers.ofString());
    }

    @Test void taskAndFollowUpBelongToTheAccountAcrossSessions() throws Exception {
        var laptop=device(); var phone=device(); var other=device();
        String user = "demo-"+UUID.randomUUID();
        String credentials = "{\"username\":\""+user+"\",\"password\":\"sample-password-only\"}";
        assertEquals(201,call(laptop,"/account/register",credentials).statusCode());
        assertEquals(401,call(phone,"/tasks",null).statusCode());
        assertEquals(200,call(phone,"/account/login",credentials).statusCode());
        assertEquals(201,call(other,"/account/register",credentials.replace(user,"user-"+UUID.randomUUID())).statusCode());
        String id=UUID.randomUUID().toString();
        String payload="{\"id\":\""+id+"\",\"input\":\"example\",\"capability\":\"IMAGE\"}";
        assertEquals(202,call(laptop,"/tasks",payload).statusCode());
        assertEquals(202,call(phone,"/tasks",payload).statusCode());
        assertEquals(409,call(phone,"/tasks",payload.replace("example","different")).statusCode());
        assertEquals(1,json.readTree(call(phone,"/tasks",null).body()).size());
        assertEquals(0,json.readTree(call(other,"/tasks",null).body()).size());
        String path="/tasks/"+id;
        assertEquals(404,call(other,path,null).statusCode());
        String q="{\"id\":\""+UUID.randomUUID()+"\",\"question\":\"What's the update?\"}";
        assertEquals(404,call(other,path+"/updates",q).statusCode());
        var queued=call(phone,path+"/updates",q);
        assertEquals(200,queued.statusCode());
        assertTrue(queued.body().contains("queued"));
        assertEquals(queued.body(),call(laptop,path+"/updates",q).body());
        assertEquals(204,call(laptop,"/account/logout","{}").statusCode());
        assertEquals(401,call(laptop,path,null).statusCode());
        runner.dispatch(); // No image worker is configured in this test.
        var detail=json.readTree(call(phone,path,null).body());
        assertEquals("FAILED",detail.at("/summary/state").asText());
        assertEquals(1,detail.path("updates").size());
        assertFalse(detail.path("error").asText().isBlank());
    }
}
