package com.dhir.spring_boot.workspace;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatus;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
class WorkspaceWeb implements WebMvcConfigurer {
    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new HandlerInterceptor() {
            @Override public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object handler) throws Exception {
                res.setHeader("Cache-Control", "no-store");
                // A cross-origin form cannot set this header. Only configured origins pass the browser preflight.
                if ("POST".equals(req.getMethod()) && !"1".equals(req.getHeader("X-Nexus-Workspace"))) {
                    res.sendError(HttpStatus.FORBIDDEN.value()); return false;
                }
                return true;
            }
        }).addPathPatterns("/api/workspace/**");
    }
}
