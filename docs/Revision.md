# Project Revision Guide & Deep-Dive Q&A

A living, in-depth technical revision reference for the **File Management App** (`Node.js` + `Express 5` + `MongoDB/Mongoose` + `JWT` + `bcrypt` + `Multer` + `AWS S3` + `EJS`).  
Every answer below connects core computer-science / web fundamentals directly to how this project works in code.

---

## Table of Contents

1. [What is Node.js and V8, and how does it work?](#1-what-is-nodejs-and-v8-and-how-does-it-work)
2. [What is JWT, what are its components, and how does it help in verification?](#2-what-is-jwt-what-are-its-components-and-how-does-it-help-in-verification)
3. [What are Cookies, how is their validity checked, what is `sameSite: 'lax'`, and how does `maxAge` differ from JWT `expiresIn`?](#3-what-are-cookies-how-is-their-validity-checked-what-is-samesite-lax-and-how-does-maxage-differ-from-jwt-expiresin)
4. [What is `bcrypt`, what is salting, and what are rounds of salting?](#4-what-is-bcrypt-what-is-salting-and-what-are-rounds-of-salting)
5. [Journey of a Request from Client to Server (API) and Back](#5-journey-of-a-request-from-client-to-server-api-and-back)
6. [How the Frontend UI Gets Served (SSR, View Engine / Template Engine, and `public/` Folder)](#6-how-the-frontend-ui-gets-served-ssr-view-engine--template-engine-and-public-folder)
7. [Difference Between `PUT` and `PATCH`](#7-difference-between-put-and-patch)
8. [Journey of a Request Explained in Simpler Terms](#8-journey-of-a-request-explained-in-simpler-terms)
9. [What is `regex` (RegEx / Regular Expressions)?](#9-what-is-regex-regex--regular-expressions)
10. [All AWS S3 Methods Used in This Codebase Explained Simply](#10-all-aws-s3-methods-used-in-this-codebase-explained-simply)

---

## 1. What is Node.js and V8, and how does it work?

### 1.1 The Short Answer
- **V8** is Google's open-source, C++ **JavaScript engine** (originally built for Chrome). Its only job is to parse, compile, optimize, and execute standard ECMAScript (JavaScript) code and manage JavaScript memory (Call Stack + Heap + Garbage Collection).
- **Node.js** is a **JavaScript runtime environment** built on top of V8. V8 alone does **not** know how to read files, open TCP sockets, talk to MongoDB, parse environment variables, or run `setTimeout`. Node.js adds **libuv**, C++ bindings, and built-in APIs (`http`, `fs`, `crypto`, `path`, `process`, etc.) so JavaScript can run on a server outside the browser.

```text
Node.js Runtime = V8 Engine (JS Execution & Memory)
                + libuv (Event Loop, Non-blocking Async I/O, Thread Pool)
                + C++ Bindings & Core APIs (http, fs, crypto, net, dns, streams)
```

---

### 1.2 Inside the V8 Engine (How JS Actually Runs)
Unlike older interpreters that read JavaScript line by line slowly, V8 uses a **JIT (Just-In-Time) compilation pipeline**:

```mermaid
flowchart LR
    A["JS Source Code"] --> B["Parser"]
    B --> C["AST (Abstract Syntax Tree)"]
    C --> D["Ignition (Bytecode Interpreter)"]
    D -->|"Runs immediately & collects type feedback"| E["Profiler / Feedback Vector"]
    E -->|"Hot function detected"| F["TurboFan (Optimizing Compiler)"]
    F --> G["Optimized Machine Code"]
    G -->|"Type assumption violated (Deopt)"| D
```

1. **Parser → AST**: Converts your `.js` text (e.g., `controllers/authController.js`) into an Abstract Syntax Tree (a structured tree of tokens/expressions).
2. **Ignition (Interpreter)**: Converts the AST into compact **bytecode** and starts executing immediately (fast startup).
3. **Profiler / Feedback Vector**: Watches which functions run repeatedly ("hot" functions) and what data types flow through them (e.g., numbers vs strings vs object shapes / Hidden Classes).
4. **TurboFan (Optimizing Compiler)**: Compiles hot bytecode into highly optimized **native CPU machine code** assuming those observed types stay consistent.
5. **Deoptimization (Bailout)**: Because JS is dynamically typed, if a function suddenly receives a different type than expected, V8 safely drops back ("deoptimizes") to Ignition bytecode.
6. **Memory Model**:
   - **Call Stack**: Stores execution frames (local primitives, function calls, pointers to objects). There is **one Call Stack** per main JS thread.
   - **Memory Heap**: Stores objects, arrays, functions, closures. Managed automatically by V8's **Generational Garbage Collector** (New Space/Scavenger for short-lived objects like request payloads, and Old Space/Mark-Sweep-Compact for long-lived objects like Express app config and Mongoose schemas).

---

### 1.3 Inside Node.js & `libuv` (How Concurrency Works with 1 JS Thread)
A classic question: *"If JavaScript is single-threaded, how can Node.js handle thousands of concurrent users uploading files or querying MongoDB?"*

The secret is **Event-Driven Non-Blocking I/O** powered by **libuv** (a C library):

```mermaid
flowchart TB
    subgraph MainThread["Main Thread (Single-Threaded JS)"]
        CS["V8 Call Stack"]
        Micro["Microtask Queue (process.nextTick & Promise callbacks)"]
        EL["libuv Event Loop Phases"]
    end

    subgraph LibuvAndOS["libuv & OS Layer (Multi-Threaded / Async)"]
        OS["OS Kernel Async I/O (IOCP on Windows / epoll on Linux / kqueue on macOS) - Network Sockets, HTTP, DB"]
        TP["libuv Thread Pool (Default 4 Threads) - fs I/O, dns.lookup, bcrypt, crypto, zlib"]
    end

    CS -->|"1. Sync JS runs to completion"| EL
    CS -->|"2. Async network request (MongoDB / S3)"| OS
    CS -->|"3. Heavy C++ async task (bcrypt.hash / fs)"| TP
    OS -->|"Completed event callback"| EL
    TP -->|"Completed task callback"| EL
    EL -->|"Pushes callback / resolves Promise"| Micro
    Micro -->|"Drained before next Event Loop phase"| CS
```

#### Step-by-step Execution Model
1. **Your JS runs synchronously on the Main Thread** until the Call Stack is empty.
2. When your code starts an **async network operation** (e.g., `User.findOne({ emailId })` over TCP to MongoDB, or an AWS S3 upload), Node hands the socket to **libuv → OS Kernel** (`IOCP` on Windows, `epoll` on Linux). **No thread sits idle waiting.**
3. When your code starts an **OS-blocking or CPU-heavy C++ operation** (e.g., `await bcrypt.hash(password, 10)` or `fs` disk reads/writes), libuv offloads it to one of the **4 background worker threads** in the `libuv` Thread Pool (`UV_THREADPOOL_SIZE`).
4. Meanwhile, the Main Thread immediately moves on to serve **other incoming HTTP requests**.
5. Once the OS or thread pool finishes, the callback/Promise resolution is queued.
6. The **Event Loop** cycles through phases in order:
   - **Microtasks** (`process.nextTick` first, then `Promise.then` / `async-await` continuations) run **between every phase** and after every callback!
   - **Timers**: `setTimeout` / `setInterval` callbacks whose delay expired.
   - **Pending Callbacks**: Deferred system/TCP error callbacks.
   - **Poll**: Retrieves new I/O events (incoming HTTP requests, DB responses, file reads) and executes their callbacks.
   - **Check**: `setImmediate()` callbacks.
   - **Close Callbacks**: e.g., `socket.on('close', ...)`.

#### In This Project
- In [index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L54-L57), `app.listen(PORT)` asks Node's `http` module + `libuv` to bind a TCP socket and keep the Event Loop alive waiting for HTTP traffic.
- In [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L13), `await bcrypt.hash(password, 10)` runs on the `libuv` thread pool so hashing one user's password never freezes the server for other users.
- **Golden Rule**: Never run heavy synchronous CPU loops or `*Sync()` methods (like `bcrypt.hashSync` or `fs.readFileSync`) inside request handlers—those block the single V8 Call Stack for *all* users!

---

## 2. What is JWT, what are its components, and how does it help in verification?

### 2.1 What is JWT?
**JWT (JSON Web Token, RFC 7519)** is a compact, URL-safe, **stateless** token format used to securely transmit claims (like user ID and email) between a server and a client.

- **Why "stateless"?** Unlike classic server sessions (where the server stores `sessionId -> user` in RAM or Redis and looks it up on every request), a JWT **carries the signed user claims inside the token itself**. The server doesn't have to store active tokens in a database to prove the token wasn't tampered with.

---

### 2.2 The 3 Components of a JWT
A JWT is three **Base64URL-encoded** strings separated by dots (`.`):

```text
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 . eyJfaWQiOiI2N2ExLi4uIiwiZW1haWxJZCI6InVzZXJAZXhhbXBsZS5jb20iLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMzYwMH0 . SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c
└───────────── HEADER ─────────────┘   └──────────────────────────────────────── PAYLOAD ────────────────────────────────────────┘   └──────────────── SIGNATURE ────────────────┘
```

| Part | What It Contains | How It's Created | Security Note |
| :--- | :--- | :--- | :--- |
| **1. Header** | Token metadata: signing algorithm (`alg`) & token type (`typ`). E.g. `{"alg":"HS256","typ":"JWT"}` | `base64UrlEncode(JSON.stringify(header))` | Readable by anyone! Not encrypted. |
| **2. Payload (Claims)** | User data + standard metadata claims:<br>• Custom claims (from [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L22-L26)): `_id`, `emailId`<br>• Registered claims added by `jsonwebtoken`: `iat` (Issued At timestamp), `exp` (Expiration timestamp from `{ expiresIn: '1h' }`) | `base64UrlEncode(JSON.stringify(payload))` | **Base64URL is encoding, NOT encryption!** Anyone with the token can decode and read `_id` and `emailId`. **Never put passwords or secrets in the payload.** |
| **3. Signature** | Cryptographic proof of authenticity & integrity | `HMACSHA256(base64UrlHeader + "." + base64UrlPayload, process.env.JWT_KEY)` | Cannot be forged or modified without knowing `process.env.JWT_KEY` on the server. |

> **Important Distinction — Encoding vs. Encryption vs. Hashing/MAC:**
> - **Base64URL** (Header & Payload): Reversible encoding to make JSON safe for HTTP headers/URLs. Zero secrecy.
> - **HMAC-SHA256** (Signature): One-way keyed cryptographic hash (Message Authentication Code). Guarantees **integrity** (data wasn't modified) and **authenticity** (issued by your server).

---

### 2.3 How JWT Helps in Verification (Step-by-Step)
In this project, tokens are signed in [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L22-L26) and verified on protected routes in [userMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/userMiddleware.js#L24-L37).

```mermaid
sequenceDiagram
    participant C as Client (Browser / Postman)
    participant S as Server (userMiddleware.js)
    participant DB as MongoDB (User Collection)

    Note over C: Sends token in Cookie ("token") or Header ("Authorization: Bearer <jwt>")
    C->>S: Request to /api/file/all or /api/user/profile

    S->>S: 1. Split JWT on "." into Header, Payload, Signature
    S->>S: 2. Decode Header -> confirm alg (e.g. HS256)
    S->>S: 3. Recompute HMAC-SHA256(Header.Payload, JWT_KEY)
    S->>S: 4. Constant-time compare recomputed sig == received sig

    alt Signature Mismatch or Malformed
        S-->>C: 401 "Invalid token. Please log in again." (JsonWebTokenError)
    else Signature Valid -> Check Expiration (exp)
        S->>S: 5. Compare current server UTC epoch vs payload.exp
        alt Current Time > exp
            S-->>C: 401 "Your session has expired. Please log in again." (TokenExpiredError)
        else Not Expired
            S->>S: 6. Check mongoose.Types.ObjectId.isValid(payload._id)
            S->>DB: 7. User.findById(payload._id)
            alt User Deleted / Not Found
                S-->>C: 401 "User not found. Please log in again."
            else User Exists
                S->>S: 8. Attach req.result = user & call next()
            end
        end
    end
```

#### Why Tampering Fails Immediately
Suppose an attacker decodes the Payload, changes `_id` to another user's ID (or pushes `exp` 10 years forward), re-encodes it to Base64URL, and keeps the original Signature:
- When `jwt.verify(token, process.env.JWT_KEY)` runs on the server, it hashes the **modified** `Header.Payload` with `JWT_KEY`.
- Even a 1-character change in Payload produces a completely different 256-bit HMAC (the **avalanche effect**).
- The recomputed signature will **not** match the signature attached to the token → `jwt.verify()` throws `JsonWebTokenError`, caught by [errorMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/errorMiddleware.js#L32-L40), returning `401 Unauthorized`.

#### Why `userMiddleware.js` Also Queries MongoDB (`User.findById`)
Pure stateless JWT alone cannot know if a user's account was **deleted** after the token was issued. By checking `User.findById(payload._id)` in [userMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/userMiddleware.js#L31-L36), our app prevents a valid-looking token for a deleted account from accessing files, and attaches the fresh `user` document to `req.result`.

---

## 3. What are Cookies, how is their validity checked, what is `sameSite: 'lax'`, and how does `maxAge` differ from JWT `expiresIn`?

### 3.1 What is an HTTP Cookie?
An **HTTP Cookie** is a small piece of key–value data that a server sends to the client via the `Set-Cookie` HTTP response header. The browser stores it in its cookie jar (scoped to a domain/path) and **automatically attaches it** in the `Cookie` request header on every subsequent matching request to that server.

In [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L28-L32):
```javascript
res.cookie('token', token, {
    httpOnly: true,
    maxAge: 60 * 60 * 1000, // 1 hour in ms
    sameSite: 'lax'
});
```
This translates into an HTTP response header like:
```http
Set-Cookie: token=eyJhbGci...; Max-Age=3600; Path=/; Expires=Mon, 30 Nov 2026 05:13:10 GMT; HttpOnly; SameSite=Lax
```

- **`httpOnly: true`**: Prevents client-side JavaScript (`document.cookie`) from reading or modifying the cookie. Even if an attacker injects malicious JS via an **XSS (Cross-Site Scripting)** attack, they cannot steal the JWT from the cookie.
- **Logout ([authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L104))**: `res.cookie('token', '', { expires: new Date(0) })` sets an empty value with an expiration date in `1970`, instructing the browser to delete the cookie immediately.
- **Production note**: Over HTTPS in production, you also typically add `secure: true` so the browser never sends the cookie over unencrypted HTTP.

---

### 3.2 How Does Cookie Validity Get Checked?
Cookie validity is checked in **two completely separate places**:

```mermaid
flowchart LR
    subgraph ClientSide["1. Browser Check (Before Sending Request)"]
        B1["Check Domain & Path match"]
        B2["Check Max-Age / Expires > Now"]
        B3["Check Secure (HTTPS?) & SameSite policy"]
        B1 --> B2 --> B3
        B3 -->|"All pass"| Send["Attach Cookie: token=... header"]
        B3 -->|"Any fail"| Omit["Delete/Omit cookie from request"]
    end

    subgraph ServerSide["2. Express Server Check (On Receiving Request)"]
        S1["cookie-parser parses Cookie header -> req.cookies.token"]
        S2["userMiddleware checks token exists"]
        S3["jwt.verify(token, JWT_KEY) checks signature & exp"]
        S4["User.findById(payload._id) checks user exists in DB"]
        S1 --> S2 --> S3 --> S4
    end

    Send -->|"HTTP Request"| S1
```

1. **Browser-Side Check (Storage & Transport Rules)**:
   - Before making any HTTP request, the browser filters its cookie jar: Does the domain and `Path=/` match? Has `Expires` / `Max-Age` passed? Does `SameSite` allow sending it from the current origin?
   - If expired, the browser deletes it and **never sends it**.
   - **Crucial Limitation**: The browser **never verifies the cryptographic signature** of the cookie value, and anyone using Postman, `curl`, or browser DevTools can manually forge or re-send an expired cookie header. **Browser-side cookie checks are NOT security enforcement.**
2. **Server-Side Check (Cryptographic & Business Rules)**:
   - Express uses `app.use(cookieParser())` ([index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L21)) to parse the raw `Cookie` header string (`"token=abc; theme=dark"`) into a JS object `req.cookies` (`{ token: 'abc', theme: 'dark' }`).
   - Note: `cookie-parser` here is **not** verifying a cookie signature itself (Express's `signed: true` cookies aren't needed because the *value inside* the cookie is already a signed JWT).
   - Instead, `userMiddleware` extracts `req.cookies?.token` and hands it to `jwt.verify(token, process.env.JWT_KEY)`—that is what truly validates authenticity and expiry.

---

### 3.3 What is `sameSite: 'lax'`?
Because browsers attach cookies **automatically**, an attacker's website (`evil.com`) could trick your browser into making a request to `yourapp.com` (e.g., submitting a hidden `<form method="POST" action="https://yourapp.com/api/file/123">` or `<img src="...">`), and your browser would attach your `token` cookie! That attack is called **CSRF (Cross-Site Request Forgery)**.

The `SameSite` attribute tells the browser when it is allowed to attach the cookie on **cross-site** requests:

| `SameSite` Value | Same-Site Requests (e.g. `app.com` → `app.com`) | Top-Level Cross-Site `GET` Navigation (e.g. clicking a link on Google/Email to `app.com/dashboard`) | Cross-Site Subrequests / `POST` Forms / `fetch` / `<iframe>` (e.g. `evil.com` → `app.com`) |
| :--- | :--- | :--- | :--- |
| **`Strict`** | Sent | **Blocked** (user looks logged out when clicking an external link!) | **Blocked** |
| **`Lax`** *(used in our app)* | Sent | **Allowed** (safe top-level navigation keeps user logged in) | **Blocked** (blocks cross-site `POST` CSRF, `fetch`, `<img>`, `<iframe>`) |
| **`None`** *(must also set `Secure`)* | Sent | Allowed | Allowed (needed only if frontend & backend live on completely different domains, e.g. `vercel.app` → `render.com`) |

- Why **`'lax'`** is the modern sweet spot (and default in modern browsers):
  - Protects state-changing `POST`/`PUT`/`DELETE` endpoints from cross-site CSRF form submissions.
  - Still gives good UX when a user clicks a bookmark or external link to open `/dashboard`.
  - *(Note: `'lax'` assumes `GET` routes do NOT mutate data—which is why `logout`, `upload`, `delete`, etc. in our app are `POST`/`PUT`/`DELETE`, not `GET`!)*

---

### 3.4 How Does Cookie `maxAge` Differ from JWT `expiresIn`?
In [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L25-L30), we set **both**:
- JWT: `{ expiresIn: '1h' }`
- Cookie: `{ maxAge: 60 * 60 * 1000 }`

They control **two different lifecycles**:

| Dimension | Cookie `maxAge` | JWT `expiresIn` |
| :--- | :--- | :--- |
| **Where it lives** | HTTP `Set-Cookie` header (`Max-Age` / `Expires` attribute) | Inside the signed JWT Payload as `exp` (Unix timestamp in seconds) |
| **Units in JS** | **Milliseconds** in Express `res.cookie()` (`60 * 60 * 1000` = 3,600,000 ms). Express converts it to seconds in the HTTP header (`Max-Age=3600`). | String duration (`'1h'`) or **Seconds** (`3600`) in `jwt.sign()`. Stored as epoch seconds in `exp`. |
| **Who enforces it?** | **The Client (Browser)** — decides when to delete the cookie from its jar and stop sending it. | **The Server (`jwt.verify`)** — cryptographically checks `now < payload.exp`. |
| **Can a user bypass it?** | **Yes.** Someone can copy the raw JWT string before it expires, or change their PC clock, or send it manually in Postman/`curl` after the cookie vanished. | **No.** Changing `exp` breaks the HMAC signature; the server checks its *own* clock, not the client's. |
| **Works for `Authorization: Bearer`?** | No (cookies don't apply to `Bearer` headers). | Yes (covers both cookie and `Bearer` header). |

#### What Happens If They Don't Match?
1. **Cookie `maxAge` (e.g., 10 min) < JWT `expiresIn` (e.g., 1 hr)**:
   - After 10 minutes, the browser deletes the cookie, so browser requests have no cookie (`401 Authentication required`).
   - However, if someone extracted the `token` from the JSON response (`data.token`) and sends it via `Authorization: Bearer <token>` in Postman, it **still works for the remaining 50 minutes**!
2. **Cookie `maxAge` (e.g., 7 days) > JWT `expiresIn` (e.g., 1 hr)**:
   - After 1 hour, the browser keeps sending the cookie for the next 6 days, 23 hours—but every request fails on the server with `401 TokenExpiredError` ("Your session has expired. Please log in again.").
3. **In Our Project**: Both are intentionally matched to **1 hour** (`'1h'` and `60 * 60 * 1000` ms) so the browser stops sending the cookie right around when the JWT itself becomes invalid.

---

## 4. What is `bcrypt`, what is salting, and what are rounds of salting?

### 4.1 Why Can't We Use Plain Hashing (`SHA-256` / `MD5`) for Passwords?
General-purpose cryptographic hashes like `SHA-256` are designed to be **blazingly fast** (for checking file checksums, Git commits, TLS). That makes them terrible for passwords:
1. **Brute-Force Speed**: Modern GPUs can compute **billions of SHA-256 hashes per second**, cracking short/medium passwords in minutes.
2. **Deterministic Output → Rainbow Tables**: Without a salt, `SHA256("Password123")` is *always* identical for every user on every website. Attackers use precomputed lookup tables (**Rainbow Tables**) to crack millions of leaked hashes instantly—and can immediately spot two users who picked the same password.

---

### 4.2 What is `bcrypt`?
**`bcrypt`** is an **adaptive password-hashing function** designed by Niels Provos and David Mazières (1999), based on the **Blowfish** block cipher's expensive key-setup algorithm (*Eksblowfish*).

Key properties:
- **Intentionally Slow**: Takes tens to hundreds of milliseconds per hash (negligible for one login, devastating for an attacker trying 10 million guesses).
- **Adaptive (Future-Proof)**: As CPUs get faster over decades, you simply bump the **cost factor** (`10` → `12` → `14`) without changing the algorithm.
- **Built-in Salting**: Automatically generates a unique cryptographic salt and embeds it inside the output string.
- **Non-blocking in Node.js**: Calling `await bcrypt.hash(password, 10)` and `await bcrypt.compare(password, user.password)` in [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L13-L64) runs the C++ Blowfish loop on **libuv's worker thread pool**, keeping the main Event Loop free.

---

### 4.3 What is Salting?
A **salt** is a unique, cryptographically random **128-bit (16-byte)** string generated fresh every time a password is hashed.

```text
User A password: "Password@123" + Random Salt A -> Hash A: $2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy
User B password: "Password@123" + Random Salt B -> Hash B: $2b$10$vI8aWBnW3fID.ZQ4/zo1G.q1lRps.9cGLcZEiGDMVr5yUP1KUOYTa
```

- **Even with identical passwords, the stored hashes are completely different.**
- Precomputed Rainbow Tables become useless because an attacker would have to build a separate table for every single user's unique salt.
- **Is the salt secret?** **No!** The salt is stored in plain text inside the resulting hash string in MongoDB so `bcrypt.compare()` knows which salt to extract and re-apply during login.

#### Anatomy of a `bcrypt` Output String
```text
$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy
└─┬┘└┬┘└──────────┬──────────┘└──────────────┬──────────────┘
  │  │            │                          │
  │  │            │                          └─ 31 chars: 184-bit Password Hash
  │  │            └──────────────────────────── 22 chars: 128-bit Random Salt
  │  └───────────────────────────────────────── Cost Factor (10 -> 2^10 = 1,024 iterations)
  └──────────────────────────────────────────── Algorithm Version ($2b$)
```

---

### 4.4 What are "Rounds of Salting" (Cost Factor)?
In [authController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/authController.js#L13):
```javascript
const hashedPassword = await bcrypt.hash(password, 10);
```
The second argument (`10`) is commonly called `saltRounds`, though technically it is the **Cost Factor** (a logarithmic exponent, **not** "10 salts" or "10 iterations"):

$$\text{Iterations} = 2^{\text{cost}}$$

| Cost Factor (`saltRounds`) | Eksblowfish Key-Setup Rounds ($2^{\text{cost}}$) | Relative CPU Time | Practical Behavior |
| :--- | :--- | :--- | :--- |
| `4` | $2^4 = 16$ | 1x (too fast!) | Vulnerable to brute force |
| `8` | $2^8 = 256$ | 16x | Weak for modern hardware |
| **`10`** *(used here)* | $2^{10} = 1,024$ | 64x (~50–100 ms) | Good baseline balance |
| `12` | $2^{12} = 4,096$ | 256x (~200–350 ms) | Strong modern production default |
| `14` | $2^{14} = 16,384$ | 1,024x (~1+ sec) | Risk of DoS / saturating libuv's 4 threads under concurrent logins |

> **Key Rule:** Increasing `saltRounds` by just **+1** **doubles** the work required!

---

### 4.5 How `register` vs `login` Work with `bcrypt`

```mermaid
flowchart TB
    subgraph RegisterFlow["Registration (authController.register)"]
        R1["Plaintext password from req.body"] --> R2["bcrypt.hash(password, 10)"]
        R2 --> R3["Generates random 128-bit salt"]
        R3 --> R4["Runs 2^10 (1024) Eksblowfish rounds"]
        R4 --> R5["Outputs single string: $2b$10$salt+hash"]
        R5 --> R6["Saved in MongoDB User.password"]
    end

    subgraph LoginFlow["Login (authController.login)"]
        L1["Plaintext password from req.body"]
        L2["Stored user.password from MongoDB ($2b$10$salt+hash)"]
        L1 --> L3["bcrypt.compare(password, user.password)"]
        L2 --> L3
        L3 --> L4["Extracts version ($2b$), cost (10), & 22-char salt"]
        L4 --> L5["Hashes incoming password with THAT exact salt & cost"]
        L5 --> L6["Constant-time string comparison (prevents timing attacks)"]
        L6 -->|"Match"| L7["true -> Issue JWT"]
        L6 -->|"Mismatch"| L8["false -> 401 Invalid email or password"]
    end
```

Notice we **never "decrypt" a bcrypt hash**—hashing is strictly one-way. `bcrypt.compare` re-hashes the login attempt using the stored salt and checks if both resulting hashes match in constant time.

---

## 5. Journey of a Request from Client to Server (API) and Back

Let's trace the complete lifecycle—from the moment a user clicks a button in the browser (e.g., logging in via [public/js/login.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/public/js/login.js) or uploading a file on `/dashboard`) all the way through the network, Node.js, Express middleware stack, controllers, database, and back.

### 5.1 End-to-End Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["1. Client (Browser)"]
        UI["EJS View + Client JS (fetch('/api/...'))"]
        Jar["Browser Cache & Cookie Jar (attaches Cookie: token=...)"]
    end

    subgraph Network["2. Network & Transport"]
        DNS["DNS Lookup (Hostname -> IP)"]
        TCP["TCP 3-Way Handshake (+ TLS if HTTPS)"]
        HTTP["Raw HTTP Request Stream"]
    end

    subgraph NodeRuntime["3. Node.js + libuv + Express Entry (index.js)"]
        Sock["OS Socket -> libuv Poll -> Node http.Server"]
        M1["loggerMiddleware (morgan)"]
        M2["express.json() -> populates req.body"]
        M3["express.urlencoded()"]
        M4["cookieParser() -> populates req.cookies"]
        M5["express.static('public')"]
    end

    subgraph Routing["4. Router & Route Middleware"]
        R1{"Path Match?"}
        AuthR["/api/user -> authRouter (validateRequest -> controller)"]
        FileR["/api/file -> fileRouter (userMiddleware -> multer -> validateRequest -> controller)"]
        ViewR["/ -> viewRouter (render EJS HTML)"]
    end

    subgraph BackendServices["5. Controller & External I/O"]
        Ctrl["Controller Logic (bcrypt / jwt / S3 / fs)"]
        DB["MongoDB (Mongoose ODM)"]
    end

    Err["Global errorHandler(err, req, res, next)"]
    Resp["HTTP Response (Status, Headers/Set-Cookie, JSON/HTML)"]

    UI --> Jar --> DNS --> TCP --> HTTP --> Sock
    Sock --> M1 --> M2 --> M3 --> M4 --> M5 --> R1
    R1 --> AuthR
    R1 --> FileR
    R1 --> ViewR
    AuthR --> Ctrl
    FileR --> Ctrl
    Ctrl <-->|"Non-blocking async I/O"| DB
    AuthR -.->|"next(err)"| Err
    FileR -.->|"next(err)"| Err
    Ctrl -.->|"next(err)"| Err
    Ctrl --> Resp
    ViewR --> Resp
    Err --> Resp
    Resp -->|"TCP Stream -> Browser parses JSON / stores Set-Cookie"| UI
```

---

### 5.2 Phase-by-Phase Deep Dive

#### Phase 1: Client-Side Initiation ([public/js/login.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/public/js/login.js))
1. User submits the login form; `e.preventDefault()` stops default full-page reload.
2. `fetch('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emailId, password }) })` constructs an HTTP request.
3. For subsequent authenticated requests (like `fetch('/api/file/all')`), the browser automatically checks its **Cookie Jar** for domain/path/expiry/`SameSite` rules and attaches `Cookie: token=...`.

#### Phase 2: Network & Transport Layer
4. **DNS Resolution**: Resolves hostname (e.g., `localhost` → `127.0.0.1` via hosts/OS resolver, or a domain via DNS servers).
5. **TCP 3-Way Handshake**: `SYN` → `SYN-ACK` → `ACK` establishes a reliable connection between client ephemeral port and server port (`PORT`, e.g., `5000`). *(If HTTPS, a TLS handshake also exchanges keys/certificates here.)*
6. **HTTP Request Transmission**: Client writes the raw HTTP bytes over the socket:
   ```http
   POST /api/user/login HTTP/1.1
   Host: localhost:5000
   Content-Type: application/json
   Content-Length: 52

   {"emailId":"user@example.com","password":"Password@1"}
   ```

#### Phase 3: OS → `libuv` → Node `http.Server` → Express Global Stack ([index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L15-L43))
7. The OS socket receives the TCP packets; **libuv** wakes up on the Poll phase and passes the stream to Node's `http.Server`.
8. Node parses headers into `req` (`http.IncomingMessage`), creates `res` (`http.ServerResponse`), and invokes the Express `app(req, res)` function.
9. **Express executes middlewares strictly in registration order** (`index.js`):
   - `loggerMiddleware` ([middleware/loggerMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/loggerMiddleware.js)): Registers a listener on `res` finish so it can log method, URL, status, size, and response time once the response completes. Calls `next()`.
   - `express.json()`: Checks `Content-Type: application/json`; buffers the incoming stream and parses JSON into `req.body`. Calls `next()`.
   - `express.urlencoded({ extended: true })`: Skips if not form-urlencoded; calls `next()`.
   - `cookieParser()`: Parses `req.headers.cookie` into `req.cookies`. Calls `next()`.
   - `express.static('public')`: Checks if `/api/user/login` matches a file inside `public/`. It doesn't, so it calls `next()`.

#### Phase 4: Router Matching, Route Middlewares & Controller
Let's contrast **Public Auth** vs **Protected File Upload** in a sequence diagram:

```mermaid
sequenceDiagram
    participant C as Client
    participant App as Express Global Stack (index.js)
    participant Val as validateMiddleware (Zod)
    participant AuthM as userMiddleware (JWT + DB)
    participant Multer as uploadMiddleware (Multer)
    participant Ctrl as Controller
    participant ErrM as errorMiddleware

    Note over C,ErrM: Case A: POST /api/user/login
    C->>App: POST /api/user/login + JSON body
    App->>Val: validateRequest(loginSchema)
    alt Invalid email/missing password
        Val->>ErrM: next(new AppError(..., 400))
        ErrM-->>C: 400 JSON { success: false, message }
    else Valid body (trimmed & lowercased)
        Val->>Ctrl: login(req, res, next)
        Ctrl->>Ctrl: User.findOne -> bcrypt.compare -> jwt.sign
        Ctrl-->>C: 200 JSON + Set-Cookie: token=... (HttpOnly, Lax)
    end

    Note over C,ErrM: Case B: POST /api/file/upload
    C->>App: POST /api/file/upload + Cookie + multipart/form-data
    App->>AuthM: fileRouter.use(userMiddleware)
    AuthM->>AuthM: Read req.cookies.token -> jwt.verify -> User.findById
    AuthM->>Multer: upload.single('file') (streams binary to disk/memory)
    Multer->>Ctrl: uploadFile(req, res, next) (uses req.result & req.file)
    Ctrl-->>C: 201 JSON (File metadata)
```

- **If any step fails** (e.g. `AppError`, `JsonWebTokenError`, `TokenExpiredError`, `MulterError`, Mongoose `ValidationError` or duplicate key `11000`), `next(err)` is called. Express **skips all remaining regular routes/middlewares** and jumps straight to the 4-parameter `errorHandler(err, req, res, next)` in [middleware/errorMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/errorMiddleware.js), which normalizes the status code and returns `{ success: false, message }`.

#### Phase 5: Response Back to Client
10. Calling `res.status(200).json({...})` sets the HTTP status line, adds `Content-Type: application/json`, includes any `Set-Cookie` headers, and writes the JSON string to the TCP socket.
11. `morgan` finishes timing and logs e.g. `POST /api/user/login 200 248 - 74.312 ms`.
12. Back in the browser:
    - Browser reads `Set-Cookie` and saves `token` in its Cookie Jar.
    - `await fetch(...)` resolves with the `Response` object.
    - `await res.json()` parses the response body; [public/js/login.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/public/js/login.js#L18-L23) displays `"Login successful! Redirecting..."` and navigates to `/dashboard` (which triggers a brand-new `GET /dashboard` request—this time with the `token` cookie automatically attached!).

---

## 6. How the Frontend UI Gets Served (SSR, View Engine / Template Engine, and `public/` Folder)

When you type `http://localhost:5000/login` or `http://localhost:5000/dashboard` in your browser, you are NOT opening a React app from a separate frontend server—your **Express backend itself serves the HTML, CSS, and browser JavaScript**. Let's break down every moving piece clearly.

### 6.1 What is SSR (Server-Side Rendering) vs. CSR (Client-Side Rendering)?

| Approach | How It Works | What the Server Sends First | Examples |
| :--- | :--- | :--- | :--- |
| **CSR (Client-Side Rendering / SPA)** | Server sends an almost empty HTML file (`<div id="root"></div>`) + a huge JS bundle. The browser runs JS to build the entire UI. | Empty HTML shell + JS bundle | React, Vue, Angular (Vite) |
| **Pure SSR (Server-Side Rendering)** | Server fetches data from DB, plugs it into an HTML template on the server, and sends **complete ready-to-display HTML**. | Full HTML with data already inside | Traditional EJS / Pug / Handlebars / Next.js SSR |
| **Hybrid SSR + API Fetch *(Used in This App!)*** | Server renders the HTML page using **EJS** (`views/*.ejs`), browser loads CSS & JS from **`public/`**, and that browser JS calls JSON APIs (`/api/user/profile`, `/api/file/all`) to populate dynamic tables. | HTML structure from EJS + Static CSS/JS + JSON data on fetch | Our File Management App |

---

### 6.2 What is a View Engine / Template Engine (EJS)?
Browsers only understand **HTML, CSS, and JS**—they cannot understand `.ejs` files or variables directly.

A **View Engine (Template Engine)**—here **EJS (Embedded JavaScript)**—is a server-side tool that:
1. Reads a template file (like [views/dashboard.ejs](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/views/dashboard.ejs)) from disk.
2. Evaluates any embedded JavaScript tags (`<% if (...) { %>`, `<%= userName %>`) if data was passed to `res.render()`.
3. Converts the template into **pure, plain HTML**.
4. Sends that HTML back to the browser with `Content-Type: text/html`.

#### How Express Knows About EJS ([index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L26-L28))
```javascript
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
```
- `app.set('view engine', 'ejs')`: Tells Express *"whenever I call `res.render('login')`, automatically look for a `.ejs` file and use the `ejs` package to convert it to HTML."*
- `app.set('views', path.join(__dirname, 'views'))`: Tells Express **which folder** holds the `.ejs` templates (`views/`).

#### How Routes Serve Those Views ([routes/viewRoutes.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/routes/viewRoutes.js) & [controllers/viewController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/viewController.js))
- `GET /` → `renderHome` → `res.redirect('/dashboard')` (tells the browser to go to `/dashboard`)
- `GET /login` → `renderLogin` → `res.render('login')` (compiles `views/login.ejs` → sends HTML)
- `GET /register` → `renderRegister` → `res.render('register')` (compiles `views/register.ejs` → sends HTML)
- `GET /dashboard` → `renderDashboard` → `res.render('dashboard')` (compiles `views/dashboard.ejs` → sends HTML)

---

### 6.3 What is the `public/` Folder's Role (`express.static`)?
Look inside [views/login.ejs](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/views/login.ejs#L7-L28):
```html
<link rel="stylesheet" href="/css/login.css">
...
<script src="/js/login.js"></script>
```
Notice the URLs are `/css/login.css` and `/js/login.js`—**NOT** `/public/css/login.css`!

Why? Because of this single line in [index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L24):
```javascript
app.use(express.static(path.join(__dirname, 'public')));
```

- **Why do we need `express.static`?** By default, Express protects your server's filesystem—a user in a browser cannot just request `/controllers/authController.js` or `/.env` and download your backend code! You must explicitly expose a folder of "safe, public assets" (CSS, client-side JS, images, icons).
- **What `express.static` does:** It mounts the `public/` directory at the root URL `/`.
  - Browser requests `GET /css/login.css` → Express checks `public/css/login.css` → if found, sends the file immediately with `Content-Type: text/css` and stops!
  - Browser requests `GET /js/login.js` → Express checks `public/js/login.js` → sends it with `Content-Type: application/javascript`!
  - Browser requests `GET /login` → `express.static` checks `public/login` → does **not** exist → calls `next()`, passing the request down to `viewRouter`!
- **Why Middleware Order Matters:** In `index.js`, `express.static` is placed **above** `viewRouter`, so CSS/JS files are served fast before route handlers even run.

---

### 6.4 Complete Step-by-Step Flow: Opening `/dashboard` in the Browser

```mermaid
sequenceDiagram
    participant B as Browser
    participant Static as express.static (public/)
    participant ViewR as viewRouter + EJS (views/)
    participant APIR as API Routers (/api/*)

    Note over B,APIR: Step 1 - Browser asks for the HTML page
    B->>Static: GET /dashboard (Cookie: token=...)
    Static-->>ViewR: Not in public/, call next()
    ViewR->>ViewR: renderDashboard -> res.render('dashboard')
    ViewR-->>B: 200 OK (Compiled HTML from views/dashboard.ejs)

    Note over B,APIR: Step 2 - Browser reads HTML and sees link & script tags
    B->>Static: GET /css/dashboard.css
    Static-->>B: 200 OK (public/css/dashboard.css)
    B->>Static: GET /js/dashboard.js
    Static-->>B: 200 OK (public/js/dashboard.js)

    Note over B,APIR: Step 3 - dashboard.js runs in browser & fetches live JSON data
    B->>APIR: GET /api/user/profile (Cookie attached automatically)
    APIR-->>B: 200 JSON (userName, filesUploadedCount) or 401 -> redirect /login
    B->>APIR: GET /api/file/all (Cookie attached automatically)
    APIR-->>B: 200 JSON (files array -> dashboard.js builds table rows)
```

Notice the clean separation of responsibilities:
- **`views/*.ejs`**: HTML structure (rendered on the server via `res.render()`).
- **`public/css/*.css`**: Styling (served statically by `express.static`).
- **`public/js/*.js`**: Browser-side interactivity (`fetch()`, DOM updates, click events — runs in the **user's browser**, NOT Node.js!).
- **`routes/*.js` (`/api/*`)**: JSON REST API endpoints that the browser JS talks to.

---

## 7. Difference Between `PUT` and `PATCH`

Both `PUT` and `PATCH` are HTTP methods used to **update** an existing resource, but they have very different meanings in REST API design.

### 7.1 The Core Difference (Replace vs. Modify)

- **`PUT` = Full Replacement**: You send the **entire, complete updated object**. If the server were storing `{ name: "Report", category: "pdf", tag: "work" }` and you `PUT` only `{ name: "Final Report" }`, strict `PUT` semantics mean the missing fields (`category`, `tag`) should be overwritten/cleared—or if the ID doesn't exist, `PUT` can even create the resource at that URL.
- **`PATCH` = Partial Modification**: You send **only the specific fields you want to change** (like applying a patch to a piece of clothing). Everything you don't mention stays untouched.

```text
Existing User: { name: "Prateek", email: "p@test.com", role: "admin" }

PUT /users/1    body: { name: "Prateek C.", email: "p@test.com", role: "admin" }  -> Replaces full object
PATCH /users/1  body: { name: "Prateek C." }                                     -> Only updates 'name'
```

### 7.2 Comparison Table

| Feature | `PUT` | `PATCH` |
| :--- | :--- | :--- |
| **Purpose** | Replace the **entire** resource | Update **only part** of the resource |
| **Payload size** | Larger (full resource fields) | Smaller (only changed fields) |
| **Idempotent?** | **Always Yes** — sending the exact same `PUT` 1 time or 10 times leaves the resource in the exact same state | **Not guaranteed** — `{ name: "A" }` is idempotent, but `{ $inc: { views: 1 } }` changes state every time |
| **Missing fields** | Conceptually reset/removed | Ignored (left as-is) |

### 7.3 Real-World Nuance in Our Codebase!
Look at [routes/fileRoutes.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/routes/fileRoutes.js#L32) and `updateFile` in [controllers/fileController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/fileController.js#L157-L205):
```javascript
fileRouter.put('/:id', upload.single('file'), validateRequest(updateFileSchema), updateFile);
```
- The route uses the **`PUT`** HTTP method, **yet inside `updateFile`**:
  - `if (hasName)` → updates `file.name` (leaves the S3 file untouched if no new file was sent).
  - `if (req.file)` → replaces the S3 file (leaves `file.name` untouched if no new name was sent).
- **Takeaway for Interviews**: In theory, `PUT` is full replacement and `PATCH` is partial update. In real Express apps, developers sometimes use `PUT` for general updates even when the controller behaves like a `PATCH` (partial update). Knowing *both* the strict REST rule and how your actual code behaves is a huge plus!

---

## 8. Journey of a Request Explained in Simpler Terms

If Section 5 felt dense, think of an HTTP request like **ordering food at a secure restaurant** (or sending a letter):

```mermaid
flowchart LR
    A["1. Customer (Browser) clicks button"] --> B["2. Delivery Route (DNS + TCP)"]
    B --> C["3. Front Desk (index.js Global Middlewares)"]
    C --> D["4. Security & Bag Check (userMiddleware + Multer + Zod)"]
    D --> E["5. Kitchen (Controller + MongoDB / S3)"]
    E --> F["6. Receipt / Food Returned (HTTP Response -> Browser UI)"]
```

### The 6 Simple Steps
1. **The Click (Browser)**: You click **Login** or **Upload**. Your browser's JavaScript (`fetch`) packs your request into an envelope (URL + method + JSON body or file). If you already logged in earlier, the browser automatically slips your **VIP badge (`token` cookie)** into the envelope.
2. **Finding the Address (DNS & TCP)**: Your browser asks DNS *"what IP address is this website?"*, shakes hands with the server over TCP so both sides are ready to talk, and sends the request across the network.
3. **The Front Desk (`index.js` Middlewares)**: Your Express server receives the request and passes it down an assembly line in order:
   - `morgan`: Starts a stopwatch to log how long the request takes.
   - `express.json()`: Unpacks JSON text into a usable JS object (`req.body`).
   - `cookieParser()`: Unpacks the cookie header into `req.cookies`.
   - `express.static('public')`: *"Are they just asking for a CSS/JS file? If yes, hand it over. If not, keep moving!"*
4. **The Security Guard & Inspector (Route Middlewares)**:
   - Express sees `/api/file/...` and sends it to `fileRouter`.
   - **`userMiddleware` (Bouncer)**: Checks your JWT cookie (`jwt.verify`) and confirms you exist in MongoDB. Invalid badge? Immediately stopped with `401 Unauthorized`.
   - **`upload.single('file')` (Multer)**: If you sent a file, extracts it from the stream into RAM (`req.file.buffer`).
   - **`validateRequest` (Zod)**: Checks that text fields follow the rules (valid email, strong password, valid name length).
5. **The Kitchen (Controller + Database / S3)**:
   - The controller (e.g., `login` or `uploadFile`) does the real work: hashes/checks password with `bcrypt`, uploads file bytes to AWS S3, or reads/writes metadata in MongoDB.
   - If anything breaks at *any* step, `next(err)` jumps straight to **`errorMiddleware.js`** so the app never crashes and always sends a clean error JSON.
6. **The Delivery Back (Response)**:
   - The controller calls `res.status(200).json(...)` (and `res.cookie(...)` on login).
   - Node sends the HTTP response back over the network, `morgan` prints the timing log, and your browser's `fetch()` updates the screen (or redirects to `/dashboard`).

---

## 9. What is `regex` (RegEx / Regular Expressions)?

### 9.1 The Simple Idea
**RegEx (Regular Expression)** is a **pattern-matching mini-language** used to check whether a string follows a rule, search inside text, or replace parts of text.

Instead of writing 30 lines of `for` loops and `if` statements like *"loop through every character, check if ASCII code is between 65 and 90..."*, you write a tiny pattern: `/[A-Z]/`.

### 9.2 Two Ways to Create a RegEx in JavaScript
1. **Regex Literal** (`/pattern/flags`) — used when the pattern is fixed in code:
   ```javascript
   const hasUppercase = /[A-Z]/;
   hasUppercase.test('hello'); // false
   hasUppercase.test('Hello'); // true
   ```
2. **`new RegExp(pattern, flags)`** — used when the pattern comes dynamically from a variable (like user search text):
   ```javascript
   const search = 'report';
   const regex = new RegExp(search, 'i'); // same as /report/i ('i' = ignore case)
   regex.test('Annual_Report.pdf'); // true
   ```

### 9.3 Common RegEx Symbols Cheat Sheet

| Symbol | Meaning | Example |
| :--- | :--- | :--- |
| `[A-Z]` | Any **one** uppercase letter (`A` through `Z`) | `"Cat"` matches (`C`) |
| `[a-z]` | Any **one** lowercase letter (`a` through `z`) | `"CAT"` fails |
| `[0-9]` or `\d` | Any **one** digit (`0` through `9`) | `"Pass1"` matches (`1`) |
| `[^A-Za-z0-9]` | Caret `^` **inside** `[...]` means **NOT** these characters (so: symbols/punctuation!) | `"Pass@1"` matches (`@`) |
| `^` (outside `[]`) | Start of the string | `/^abc/` matches `"abcdef"`, not `"xabc"` |
| `$` | End of the string | `/pdf$/` matches `"a.pdf"` |
| `.` | Any single character | `/a.c/` matches `"abc"`, `"a1c"` |
| `*` / `+` / `?` | `0 or more` / `1 or more` / `0 or 1` | `/\d+/` matches `"123"` |
| `i` (flag) | Case-insensitive matching | `/hello/i` matches `"HELLO"` |

### 9.4 Where RegEx Is Used in This Codebase
We use RegEx in **two key places**:

1. **Strong Password Rules** ([middleware/validateMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/validateMiddleware.js#L23-L29)):
   ```javascript
   const passwordValidation = z
       .string()
       .min(8, 'Password must be at least 8 characters long')
       .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
       .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
       .regex(/[0-9]/, 'Password must contain at least one number')
       .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character');
   ```
   Every `.regex(...)` runs a quick pattern test on `req.body.password` before registration reaches the controller.

2. **Case-Insensitive File Search** ([controllers/fileController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/fileController.js#L86-L89)):
   ```javascript
   if (search && search.trim().length > 0) {
       const regex = new RegExp(search.trim(), 'i');
       query.$or = [{ name: regex }, { originalName: regex }];
   }
   ```
   Because `search` comes from the query string (`?search=resume`), we build a dynamic regex with the `'i'` flag and pass it to MongoDB (`File.find(query)`). That way searching `"resume"` finds `"My_Resume_2026.pdf"` regardless of uppercase/lowercase!  
   *(Production tip: If users type special characters like `.` or `(` into `search`, escaping regex metacharacters first prevents unintended pattern errors or ReDoS.)*

---

## 10. All AWS S3 Methods Used in This Codebase Explained Simply

**Why AWS S3?** MongoDB is great for storing **small structured text** (username, file name, size, upload date), NOT raw 10 MB PDFs/images. And storing files on the Node server's local hard drive fails if you deploy to cloud hosts (ephemeral disks wipe on restart) or run multiple servers. So we store **actual file bytes in AWS S3** (cloud object storage) and store **only the file's `s3Key` + metadata in MongoDB**.

```mermaid
flowchart TB
    subgraph Config["1. config/s3.js (Setup Connection)"]
        S3C["new S3Client({ region, credentials })"]
    end

    subgraph Helper["2. utils/s3Helper.js (3 Reusable Actions)"]
        U["uploadToS3() -> PutObjectCommand + s3Client.send()"]
        D["deleteFromS3() -> DeleteObjectCommand + s3Client.send()"]
        G["getPresignedDownloadUrl() -> GetObjectCommand + getSignedUrl()"]
    end

    subgraph Ctrl["3. controllers/fileController.js (Business Flows)"]
        C1["uploadFile -> uploadToS3() + File.create()"]
        C2["downloadFile -> getPresignedDownloadUrl() -> returns URL"]
        C3["updateFile -> deleteFromS3(old) + uploadToS3(new) + file.save()"]
        C4["deleteFile -> deleteFromS3() + File.findByIdAndDelete()"]
    end

    S3C --> U
    S3C --> D
    S3C --> G
    U --> C1
    G --> C2
    D --> C3
    U --> C3
    D --> C4
```

### 10.1 `config/s3.js` — Setting Up the S3 Client
In [config/s3.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/config/s3.js):
- **`new S3Client(clientConfig)`** (from `@aws-sdk/client-s3`):
  - **What it does in simple terms:** Think of `S3Client` as logging into your AWS toolbox once when the server boots. We give it:
    1. `region`: Which AWS data center holds our bucket (e.g., `ap-southeast-2` Sydney).
    2. `credentials`: Our IAM `accessKeyId` and `secretAccessKey` from `.env` so AWS knows our server is authorized.
  - Note: Unlike Mongoose's `mongoose.connect()`, `S3Client` doesn't hold a persistent open socket—it just prepares an authenticated client ready to send HTTPS commands whenever needed.

---

### 10.2 `utils/s3Helper.js` — The 3 Helper Functions & AWS SDK Methods
In [utils/s3Helper.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/utils/s3Helper.js), we wrap AWS SDK v3's Command pattern (`s3Client.send(new SomeCommand(...))`) into 3 clean helper functions:

#### 1. `uploadToS3(file, category)`
- **How the file reaches here:** [middleware/uploadMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/uploadMiddleware.js#L6) uses `multer.memoryStorage()`, so the uploaded file stays in RAM as `file.buffer` instead of touching the server's hard drive.
- **Step by step:**
  1. `path.extname(file.originalname).toLowerCase()` extracts the extension (e.g. `.pdf`).
  2. `crypto.randomBytes(6).toString('hex')` + `Date.now()` generates a guaranteed unique filename (e.g. `1732944000000-a3f9c12b8e01.pdf`) so two users uploading `resume.pdf` never overwrite each other.
  3. Builds `s3Key = "${category}/${uniqueName}"` (e.g. `pdf/1732944000000-a3f9c12b8e01.pdf`), organizing objects cleanly in S3 by category.
  4. **`new PutObjectCommand({ Bucket, Key, Body: file.buffer, ContentType: file.mimetype })`**: Creates the "upload this object" instruction containing which bucket, what key (path), the raw bytes (`Body`), and the MIME type (`ContentType`).
  5. **`await s3Client.send(...)`**: Sends that command over HTTPS to AWS S3. Returns `{ s3Key, uniqueName }`.

#### 2. `deleteFromS3(s3Key)`
- **`new DeleteObjectCommand({ Bucket, Key: s3Key })`**: Creates the "delete this specific file" instruction using its exact `s3Key`.
- **`await s3Client.send(...)`**: Tells AWS S3 to remove that object from the bucket.

#### 3. `getPresignedDownloadUrl(s3Key, originalName = null, expiresInSeconds = 3600)`
- **Why not just make the S3 bucket public?** Because anyone on the internet with the link could download private user files forever!
- **Why not download the file to our Node server first and stream it to the user?** Because that wastes double bandwidth and slows down Node.
- **How Presigned URLs solve both:**
  1. **`new GetObjectCommand(params)`**: Describes *"fetch object `s3Key` from `Bucket`"*.
  2. **`ResponseContentDisposition: 'attachment; filename="..."'`**: An instruction embedded for S3 to send back to the browser—it forces the browser to **download** the file with its friendly original name (e.g., `MyResume.pdf`) instead of opening a weirdly named random string (`1732944000000-a3f9c1.pdf`) in a tab.
  3. **`await getSignedUrl(s3Client, command, { expiresIn: 3600 })`** (from `@aws-sdk/s3-request-presigner`): Uses your server's `AWS_SECRET_ACCESS_KEY` **locally** (no network call to AWS needed!) to generate a special, temporary signed HTTPS URL with a cryptographic signature and an expiry timer (`3600` seconds = 1 hour). Anyone with this URL can download *that single file* directly from AWS S3 until the 1-hour timer expires, after which S3 rejects it.

---

### 10.3 `controllers/fileController.js` — How Controllers Use S3 + MongoDB Together
In [controllers/fileController.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/controllers/fileController.js), every file action coordinates **both** S3 (the actual bytes) and MongoDB (the metadata):

| Controller Method | Route | What It Does Step-by-Step |
| :--- | :--- | :--- |
| **`uploadFile`** | `POST /api/file/upload` | 1. Checks `req.file` exists.<br>2. Calls **`uploadToS3(req.file, category)`** to store bytes in S3 and get `s3Key`.<br>3. Saves metadata (`name`, `originalName`, `size`, `s3Key`, `uploaded_by`, etc.) in MongoDB via `File.create(...)`.<br>4. Pushes `file._id` into `User.filesUploaded` and increments `filesUploadedCount`. |
| **`downloadFile`** | `GET /api/file/:id/download` | 1. Checks in MongoDB that the file exists **and** belongs to the logged-in user (`uploaded_by: req.result._id`).<br>2. Calls **`getPresignedDownloadUrl(file.s3Key, file.originalName)`**.<br>3. Sends `{ downloadUrl }` JSON to the frontend, so the browser downloads straight from S3. |
| **`updateFile`** | `PUT /api/file/:id` | 1. Verifies ownership in MongoDB.<br>2. Updates `file.name` if a new display name was provided.<br>3. If a replacement file (`req.file`) was uploaded: calls **`deleteFromS3(file.s3Key)`** to remove the old file from S3, calls **`uploadToS3(req.file, category)`** for the new file, updates the MongoDB fields (`s3Key`, `size`, `type`, etc.), and runs `await file.save()`. |
| **`deleteFile`** | `DELETE /api/file/:id` | 1. Verifies ownership in MongoDB.<br>2. Calls **`deleteFromS3(file.s3Key)`** to wipe the file from S3.<br>3. Removes the metadata document via `File.findByIdAndDelete(file._id)`.<br>4. Pulls `file._id` from `User.filesUploaded` and decrements `filesUploadedCount` by `1`. |

---

## Upcoming Questions & Notes
*(Subsequent questions and doubts from our revision sessions will be appended right below as new numbered sections.)*
