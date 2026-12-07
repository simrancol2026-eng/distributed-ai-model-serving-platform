package com.dhir.spring_boot.workspace;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/workspace/account")
public class WorkspaceAccounts {
    record Credentials(String username, String password) {}
    record Account(String username) {}
    private record Stored(String salt, String hash) {}
    private static final String USER = "nexus.workspace.user";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] DUMMY_SALT = new byte[16];
    private final JdbcClient db;

    WorkspaceAccounts(JdbcClient db) { this.db = db; }

    static String owner(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        if (session != null && session.getAttribute(USER) instanceof String username) return username;
        throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in to your workspace.");
    }

    private static String username(Credentials c) {
        if (c == null || c.username() == null || c.password() == null || c.password().length() > 256)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a username and password.");
        String name = c.username().strip().toLowerCase(Locale.ROOT);
        if (!name.matches("[a-z0-9][a-z0-9._-]{2,63}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a 3–64 character username.");
        return name;
    }

    private static byte[] hash(String password, byte[] salt) {
        var spec = new PBEKeySpec(password.toCharArray(), salt, 600_000, 256);
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Password hashing unavailable", e);
        } finally { spec.clearPassword(); }
    }

    private static Account signIn(HttpServletRequest req, String name) {
        HttpSession old = req.getSession(false);
        if (old != null) old.invalidate();
        req.getSession(true).setAttribute(USER, name);
        return new Account(name);
    }

    @PostMapping(value="/register", consumes="application/json")
    @ResponseStatus(HttpStatus.CREATED)
    public Account register(@RequestBody Credentials c, HttpServletRequest req) {
        String name = username(c);
        if (c.password().length() < 12)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use at least 12 password characters.");
        byte[] salt = new byte[16]; RANDOM.nextBytes(salt);
        var b64 = Base64.getEncoder();
        try {
            db.sql("INSERT INTO workspace_accounts(username,salt,password_hash) VALUES (?,?,?)")
                .params(name, b64.encodeToString(salt), b64.encodeToString(hash(c.password(),salt))).update();
        } catch (DuplicateKeyException e) { throw new ResponseStatusException(HttpStatus.CONFLICT, "Username unavailable."); }
        return signIn(req, name);
    }

    @PostMapping(value="/login", consumes="application/json")
    public Account login(@RequestBody Credentials c, HttpServletRequest req) {
        String name = username(c);
        var user = db.sql("SELECT salt,password_hash FROM workspace_accounts WHERE username=?").param(name)
                .query((rs,n)->new Stored(rs.getString(1),rs.getString(2))).optional();
        byte[] salt = user.map(u->Base64.getDecoder().decode(u.salt())).orElse(DUMMY_SALT);
        byte[] computed = hash(c.password(), salt);
        if (user.isEmpty() || !MessageDigest.isEqual(computed, Base64.getDecoder().decode(user.get().hash())))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Incorrect username or password.");
        return signIn(req, name);
    }

    @GetMapping
    public Account me(HttpServletRequest req) { return new Account(owner(req)); }

    @PostMapping("/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void logout(HttpServletRequest req) {
        var session = req.getSession(false);
        if (session != null) session.invalidate();
    }
}
