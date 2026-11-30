# Beginner-Friendly Line-by-Line Guide to `tests/upload.test.js`

This guide explains every single line of [tests/upload.test.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/tests/upload.test.js) from scratch—even if you have never written an automated test before.

---

## 1. Quick Mental Model Before Reading the Code

When a real user uploads a file in your app, this happens:
```text
Client (Browser/Postman)
   │  POST /api/file/upload (with JWT token + file)
   ▼
userMiddleware   ──► Checks JWT & looks up User in MongoDB
   ▼
uploadMiddleware ──► Parses multipart file, checks size & file extension
   ▼
uploadFile       ──► Uploads file to AWS S3, saves File in MongoDB, updates User
   ▼
Response (201)   ──► Sends JSON back to client
```

In an **automated test**, we want to test all of your Express logic (routes, JWT auth, Multer rules, controller logic, error handler) **without** actually connecting to MongoDB or uploading real files to AWS S3.

To do that, we use two tools:
1. **Jest** — runs the tests, lets us **mock** (fake) MongoDB & S3, and checks results with `expect(...)`.
2. **Supertest** — pretends to be Postman/Browser by sending fake HTTP requests directly to your Express `app`.

---

## 2. Line-by-Line Explanation

### Section A: Setting Test Environment Variables (Lines 1–4)

```javascript
1: // Set test environment variables before importing the Express app
2: process.env.NODE_ENV = 'test';
3: process.env.JWT_KEY = 'test-jwt-secret-key';
4: process.env.MAX_FILE_SIZE_MB = '1';
```

- **Line 1:** A comment explaining *why* these lines are at the very top. Order matters! When we import `../index` later on Line 26, your app immediately reads environment variables (like `MAX_FILE_SIZE_MB` inside [middleware/uploadMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/uploadMiddleware.js#L16)). Setting them first ensures the app uses our test settings.
- **Line 2 (`process.env.NODE_ENV = 'test'`):** Tells Node/Express we are running in test mode (for example, `errorMiddleware.js` checks `NODE_ENV`).
- **Line 3 (`process.env.JWT_KEY = 'test-jwt-secret-key'`):** Sets a predictable secret key for signing and verifying JWT login tokens during tests, so tests don't break if `.env` changes.
- **Line 4 (`process.env.MAX_FILE_SIZE_MB = '1'`):** Temporarily lowers the maximum allowed file upload size to **1 MB** during tests. Why? So our "file too large" test only needs to create a ~1 MB fake file in memory instead of an 11 MB one, making tests faster.

---

### Section B: Importing Testing & Helper Libraries (Lines 6–8)

```javascript
6: const request = require('supertest');
7: const jwt = require('jsonwebtoken');
8: const mongoose = require('mongoose');
```

- **Line 6 (`request`):** Imports `supertest`. We call `request(app)` to send simulated HTTP requests (`POST`, `GET`, etc.) to our Express app.
- **Line 7 (`jwt`):** Imports `jsonwebtoken` so our test can generate real signed login tokens (just like your login controller does).
- **Line 8 (`mongoose`):** Imports `mongoose` *only* to generate valid-looking MongoDB IDs using `new mongoose.Types.ObjectId()`. (We are **not** connecting to a real MongoDB database!)

---

### Section C: Mocking MongoDB Models and AWS S3 (Lines 10–24)

```javascript
10: // Mock external dependencies BEFORE importing app so controllers/middleware use mocks
11: jest.mock('../models/user', () => ({
12:     findById: jest.fn(),
13:     findByIdAndUpdate: jest.fn()
14: }));
15: 
16: jest.mock('../models/file', () => ({
17:     create: jest.fn()
18: }));
19: 
20: jest.mock('../utils/s3Helper', () => ({
21:     uploadToS3: jest.fn(),
22:     deleteFromS3: jest.fn(),
23:     getPresignedDownloadUrl: jest.fn()
24: }));
```

- **What `jest.mock(path, factory)` does:** Whenever *any* file in your project runs `require('../models/user')`, Jest intercepts it and hands back our fake object instead of the real Mongoose model.
- **What `jest.fn()` does:** Creates an empty "spy/fake function" that:
  1. Does nothing (doesn't touch a database or network).
  2. Remembers every time it was called and what arguments were passed to it.
  3. Can be programmed per test to return fake success data (`mockResolvedValue`) or fake errors (`mockRejectedValue`).
- **Lines 11–14:** Replaces `models/user.js` with fake `findById` (used by `userMiddleware.js`) and `findByIdAndUpdate` (used by `fileController.js`).
- **Lines 16–18:** Replaces `models/file.js` with a fake `create` function (used by `fileController.js` to save file metadata).
- **Lines 20–24:** Replaces `utils/s3Helper.js` with fake `uploadToS3`, `deleteFromS3`, and `getPresignedDownloadUrl` functions so no real AWS S3 API calls are ever made.

---

### Section D: Importing the App & Getting References to Mocks (Lines 26–29)

```javascript
26: const app = require('../index');
27: const User = require('../models/user');
28: const File = require('../models/file');
29: const { uploadToS3 } = require('../utils/s3Helper');
```

- **Line 26:** Imports the Express `app` we exported from [index.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/index.js#L67). Because of `jest.mock(...)` above, `app` is now wired up to our fake `User`, `File`, and `uploadToS3`.
- **Lines 27–29:** Imports those exact mocked modules into this test file so each `test(...)` block can control what they return and check whether they were called.

---

### Section E: Test Suite Setup & `beforeEach` Hook (Lines 31–45)

```javascript
31: describe('POST /api/file/upload', () => {
32:     const mockUserId = new mongoose.Types.ObjectId().toString();
33:     const mockFileId = new mongoose.Types.ObjectId().toString();
34:     let validToken;
35: 
36:     beforeEach(() => {
37:         validToken = jwt.sign({ _id: mockUserId }, process.env.JWT_KEY, { expiresIn: '1h' });
38: 
39:         // Default authenticated user lookup
40:         User.findById.mockResolvedValue({
41:             _id: mockUserId,
42:             email: 'tester@example.com'
43:         });
44:         User.findByIdAndUpdate.mockResolvedValue({ _id: mockUserId });
45:     });
```

- **Line 31 (`describe(...)`):** Groups all related test cases under one heading (`POST /api/file/upload`) in Jest's output.
- **Line 32–33:** Generates two realistic 24-character MongoDB ObjectId strings (`mockUserId` and `mockFileId`). `userMiddleware.js` explicitly checks `mongoose.Types.ObjectId.isValid(payload._id)`, so using a real ObjectId string makes sure that check passes!
- **Line 34 (`let validToken`):** Declares a variable that will hold a fresh JWT login token before each test.
- **Line 36 (`beforeEach(...)`):** A Jest hook that automatically runs **before every single `test(...)`** in this suite so tests stay independent and clean:
  - **Line 37:** Signs a valid JWT containing `{ _id: mockUserId }` using our test `JWT_KEY`.
  - **Lines 40–43:** Tells our fake `User.findById` to return a Promise resolving to a fake user object `{ _id: mockUserId, email: 'tester@example.com' }` (so authentication succeeds by default unless a test overrides it).
  - **Line 44:** Tells `User.findByIdAndUpdate` to succeed by default.

---

### Section F: Test 1 — Happy Path with Bearer Token & Custom Name (Lines 47–110)

```javascript
47:     test('uploads a valid file with Bearer token and custom display name (201)', async () => {
```
- **Line 47:** Defines a single test case. The callback is `async` because HTTP requests (`await request(app)...`) are asynchronous.

```javascript
48:         const fileBuffer = Buffer.from('fake-png-content');
49:         uploadToS3.mockResolvedValue({
50:             s3Key: 'images/173200123-abc123.png',
51:             uniqueName: '173200123-abc123.png'
52:         });
```
- **Line 48 (`Buffer.from(...)`):** Creates a tiny in-memory binary buffer simulating a file's bytes (no real `.png` file needs to exist on disk).
- **Lines 49–52:** Programs our fake `uploadToS3` function to resolve with the S3 key and generated filename that the real `s3Helper.js` would return.

```javascript
54:         const createdFileDoc = {
55:             _id: mockFileId,
56:             name: 'My Avatar',
...
65:         };
66:         File.create.mockResolvedValue(createdFileDoc);
```
- **Lines 54–66:** Defines the fake database document we want `File.create` to return when `uploadFile` saves the record.

```javascript
68:         const res = await request(app)
69:             .post('/api/file/upload')
70:             .set('Authorization', `Bearer ${validToken}`)
71:             .field('name', '  My Avatar  ')
72:             .attach('file', fileBuffer, { filename: 'avatar.png', contentType: 'image/png' });
```
- **Line 68–69:** Uses Supertest to send a `POST` request to `/api/file/upload`.
- **Line 70 (`.set(...)`):** Attaches the `Authorization: Bearer <token>` HTTP header (which `userMiddleware` checks).
- **Line 71 (`.field(...)`):** Adds a text form field `name` with extra spaces (`'  My Avatar  '`) so we also verify your controller trims whitespace!
- **Line 72 (`.attach(...)`):** Attaches the fake file buffer under the form field `'file'`, giving it filename `'avatar.png'` and MIME type `'image/png'`. Supertest automatically encodes this as `multipart/form-data`, just like a browser form or Postman.

```javascript
74:         expect(res.statusCode).toBe(201);
75:         expect(res.body.success).toBe(true);
76:         expect(res.body.message).toBe('File uploaded successfully to S3.');
77:         expect(res.body.data.file).toMatchObject({
78:             _id: mockFileId,
79:             name: 'My Avatar',
80:             originalName: 'avatar.png',
81:             category: 'images',
82:             s3Key: 'images/173200123-abc123.png'
83:         });
```
- **Lines 74–76 (`toBe`):** Checks exact primitive values: HTTP status `201`, `success: true`, and exact message string.
- **Lines 77–83 (`toMatchObject`):** Checks that `res.body.data.file` contains at least these expected properties and values (trimmed `'My Avatar'`, category `'images'`, etc.).

```javascript
85:         expect(uploadToS3).toHaveBeenCalledTimes(1);
86:         expect(uploadToS3).toHaveBeenCalledWith(
87:             expect.objectContaining({
88:                 originalname: 'avatar.png',
89:                 mimetype: 'image/png'
90:             }),
91:             'images'
92:         );
```
- **Line 85:** Verifies `uploadToS3` was called exactly once.
- **Lines 86–92:** Verifies `uploadToS3` received Multer's file object (with `originalname` and `mimetype`) as its 1st argument and `'images'` as its 2nd argument (`category`). `expect.objectContaining(...)` ignores extra Multer fields like `buffer` or `fieldname` so the test stays clean.

```javascript
94:         expect(File.create).toHaveBeenCalledWith(
95:             expect.objectContaining({
96:                 name: 'My Avatar',
97:                 originalName: 'avatar.png',
98:                 systemFilename: '173200123-abc123.png',
99:                 category: 'images',
100:                 extension: '.png',
101:                 s3Key: 'images/173200123-abc123.png',
102:                 uploaded_by: mockUserId
103:             })
104:         );
105: 
106:         expect(User.findByIdAndUpdate).toHaveBeenCalledWith(mockUserId, {
107:             $push: { filesUploaded: mockFileId },
108:             $inc: { filesUploadedCount: 1 }
109:         });
110:     });
```
- **Lines 94–104:** Confirms the controller passed the right metadata object (including trimmed `name` and lowercase `.png` extension) to `File.create`.
- **Lines 106–109:** Confirms the user document was updated to push the new file's `_id` into `filesUploaded` and increment `filesUploadedCount` by `1`.

---

### Section G: Test 2 — Cookie Auth & Default Display Name Fallback (Lines 112–147)

```javascript
112:     test('falls back to original filename when name is omitted and accepts token cookie (201)', async () => {
...
133:         const res = await request(app)
134:             .post('/api/file/upload')
135:             .set('Cookie', [`token=${validToken}`])
136:             .attach('file', pdfBuffer, { filename: 'report.pdf', contentType: 'application/pdf' });
137: 
138:         expect(res.statusCode).toBe(201);
139:         expect(res.body.success).toBe(true);
140:         expect(File.create).toHaveBeenCalledWith(
141:             expect.objectContaining({
142:                 name: 'report.pdf',
143:                 originalName: 'report.pdf',
144:                 category: 'pdf'
145:             })
146:         );
147:     });
```

- **Lines 112–132:** Sets up a fake `.pdf` upload returning `category: 'pdf'`.
- **Line 135 (`.set('Cookie', ...)`):** Sends the JWT inside an HTTP cookie (`token=...`) instead of the `Authorization` header, testing the cookie auth branch in [middleware/userMiddleware.js](file:///c:/Users/Prateek%20Chourasiya/Desktop/CaseStudy/middleware/userMiddleware.js#L13).
- **Lines 136 & 141–146:** Since we did **not** send `.field('name', ...)`, we verify that `File.create` falls back to using `report.pdf` (the original filename) as `name`, and classifies it under `'pdf'`.

---

### Section H: Tests 3–5 — Authentication Failures (`401 Unauthorized`) (Lines 149–190)

#### Test 3: Missing Token (Lines 149–160)
```javascript
149:     test('returns 401 when no authentication token is provided', async () => {
150:         const res = await request(app)
151:             .post('/api/file/upload')
152:             .attach('file', Buffer.from('hello'), 'hello.txt');
153: 
154:         expect(res.statusCode).toBe(401);
155:         expect(res.body).toMatchObject({
156:             success: false,
157:             message: 'Authentication required. Please log in.'
158:         });
159:         expect(uploadToS3).not.toHaveBeenCalled();
160:     });
```
- **Lines 150–152:** Sends a file without any `Cookie` or `Authorization` header.
- **Lines 154–159:** Verifies `userMiddleware` blocks it with `401` and `uploadToS3` is **never** called (`.not.toHaveBeenCalled()`).

#### Test 4: Invalid/Tampered Token (Lines 162–174)
```javascript
162:     test('returns 401 when the JWT is invalid or tampered with', async () => {
163:         const res = await request(app)
164:             .post('/api/file/upload')
165:             .set('Authorization', 'Bearer invalid.jwt.token')
166:             .attach('file', Buffer.from('hello'), 'hello.txt');
167: 
168:         expect(res.statusCode).toBe(401);
169:         expect(res.body).toMatchObject({
170:             success: false,
171:             message: 'Invalid token. Please log in again.'
172:         });
173:         expect(uploadToS3).not.toHaveBeenCalled();
174:     });
```
- **Line 165:** Sends a bogus token string (`invalid.jwt.token`).
- **Lines 168–173:** `jwt.verify()` throws `JsonWebTokenError`, which `errorMiddleware.js` catches and turns into a `401` JSON response.

#### Test 5: Deleted / Non-Existent User (Lines 176–190)
```javascript
176:     test('returns 401 when authenticated user no longer exists in database', async () => {
177:         User.findById.mockResolvedValue(null);
...
184:         expect(res.statusCode).toBe(401);
185:         expect(res.body).toMatchObject({
186:             success: false,
187:             message: 'User not found. Please log in again.'
188:         });
189:         expect(uploadToS3).not.toHaveBeenCalled();
190:     });
```
- **Line 177:** Overrides the default `beforeEach` mock for *this test only*, telling `User.findById` to return `null` (simulating a user whose account was deleted after their token was issued).
- **Lines 184–189:** Verifies `userMiddleware` rejects the request with `401`.

---

### Section I: Tests 6–9 — Validation, Multer & Security Failures (`400 Bad Request`) (Lines 192–253)

#### Test 6: No File Attached (Lines 192–204)
```javascript
192:     test('returns 400 when no file is attached to the request', async () => {
193:         const res = await request(app)
194:             .post('/api/file/upload')
195:             .set('Authorization', `Bearer ${validToken}`)
196:             .send({ name: 'Missing file' });
197: 
198:         expect(res.statusCode).toBe(400);
199:         expect(res.body).toMatchObject({
200:             success: false,
201:             message: 'No file provided. Please attach a file under field name "file".'
202:         });
203:         expect(uploadToS3).not.toHaveBeenCalled();
204:     });
```
- **Line 196 (`.send(...)`):** Sends a plain JSON body instead of attaching a file. `req.file` is `undefined`, so `uploadFile` in `fileController.js` triggers a `400` `AppError`.

#### Test 7: Wrong Form Field Name (Lines 206–218)
```javascript
206:     test('returns 400 when file is uploaded under an unexpected field name', async () => {
207:         const res = await request(app)
208:             .post('/api/file/upload')
209:             .set('Authorization', `Bearer ${validToken}`)
210:             .attach('document', Buffer.from('hello'), 'hello.txt');
211: 
212:         expect(res.statusCode).toBe(400);
213:         expect(res.body).toMatchObject({
214:             success: false,
215:             message: "Unexpected file field. Please upload using field name 'file'."
216:         });
217:         expect(uploadToS3).not.toHaveBeenCalled();
218:     });
```
- **Line 210:** Attaches the file under `'document'` instead of `'file'`. Because your route uses `upload.single('file')`, Multer throws `LIMIT_UNEXPECTED_FILE`, and `errorMiddleware.js` returns `400`.

#### Test 8: Prohibited File Type (`.exe`) (Lines 220–236)
```javascript
220:     test('returns 400 when uploading a prohibited file type (.exe)', async () => {
221:         const res = await request(app)
222:             .post('/api/file/upload')
223:             .set('Authorization', `Bearer ${validToken}`)
224:             .attach('file', Buffer.from('MZ-binary'), {
225:                 filename: 'malware.exe',
226:                 contentType: 'application/x-msdownload'
227:             });
228: 
229:         expect(res.statusCode).toBe(400);
230:         expect(res.body).toMatchObject({
231:             success: false,
232:             message: 'This file type is prohibited for security reasons.'
233:         });
234:         expect(uploadToS3).not.toHaveBeenCalled();
235:         expect(File.create).not.toHaveBeenCalled();
236:     });
```
- **Lines 224–227:** Sends a file named `malware.exe`. `uploadMiddleware.js` calls `isFileAllowed(file)` from `utils/fileCategories.js`, sees `.exe` is in `DISALLOWED_EXTENSIONS`, and rejects it with `400` before `uploadToS3` or `File.create` ever runs.

#### Test 9: File Exceeds Size Limit (Lines 238–253)
```javascript
238:     test('returns 400 when uploaded file exceeds MAX_FILE_SIZE_MB limit', async () => {
239:         const oversizedBuffer = Buffer.alloc(1024 * 1024 + 10); // > 1 MB test limit
240: 
241:         const res = await request(app)
242:             .post('/api/file/upload')
243:             .set('Authorization', `Bearer ${validToken}`)
244:             .attach('file', oversizedBuffer, { filename: 'large.txt', contentType: 'text/plain' });
245: 
246:         expect(res.statusCode).toBe(400);
247:         expect(res.body).toMatchObject({
248:             success: false,
249:             message: 'File too large. Maximum allowed size is 1 MB.'
250:         });
251:         expect(uploadToS3).not.toHaveBeenCalled();
252:         expect(File.create).not.toHaveBeenCalled();
253:     });
```
- **Line 239 (`Buffer.alloc(...)`):** Allocates a buffer of `1,048,586` bytes (1 MB + 10 bytes)—just over the `MAX_FILE_SIZE_MB = '1'` limit set on Line 4.
- **Lines 246–252:** Multer throws `LIMIT_FILE_SIZE`, `errorMiddleware.js` turns it into `400` with `'File too large. Maximum allowed size is 1 MB.'`, and neither S3 nor MongoDB is touched.

---

### Section J: Test 10 — Downstream S3 Failure Handling (`500`) (Lines 255–269)

```javascript
255:     test('returns 500 and skips DB writes if S3 upload fails', async () => {
256:         uploadToS3.mockRejectedValue(new Error('S3 service unavailable'));
257: 
258:         const res = await request(app)
259:             .post('/api/file/upload')
260:             .set('Authorization', `Bearer ${validToken}`)
261:             .attach('file', Buffer.from('hello'), { filename: 'notes.txt', contentType: 'text/plain' });
262: 
263:         expect(res.statusCode).toBe(500);
264:         expect(res.body.success).toBe(false);
265:         expect(res.body.message).toBe('S3 service unavailable');
266:         expect(File.create).not.toHaveBeenCalled();
267:         expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
268:     });
269: });
```

- **Line 256 (`mockRejectedValue(...)`):** Simulates AWS S3 going down or throwing an error during upload.
- **Lines 263–267:** Verifies that:
  1. The error flows into `next(err)` → `errorMiddleware.js` → `500` response with `'S3 service unavailable'`.
  2. Crucially, `File.create` and `User.findByIdAndUpdate` are **not** called—proving your app doesn't save broken database records when the S3 upload fails!
- **Line 269:** Closes the `describe('POST /api/file/upload', ...)` block.

---

## 3. Cheat Sheet of Keywords Used

| Keyword / Method | Where It Comes From | Plain-English Meaning |
|---|---|---|
| `jest.mock(path, fn)` | Jest | Replaces a real module (DB/S3) with a fake version during tests |
| `jest.fn()` | Jest | Creates a fake function that tracks calls and can return fake values |
| `mockResolvedValue(x)` | Jest | Makes a mocked `async` function succeed and return `x` |
| `mockRejectedValue(err)` | Jest | Makes a mocked `async` function fail and throw `err` |
| `describe(name, fn)` | Jest | Groups related tests together |
| `beforeEach(fn)` | Jest | Runs setup code before each individual `test(...)` |
| `test(name, fn)` | Jest | Defines one automated test case |
| `expect(val).toBe(x)` | Jest | Checks exact equality (`===`) |
| `expect(obj).toMatchObject(sub)` | Jest | Checks that `obj` contains all keys/values in `sub` |
| `expect(fn).toHaveBeenCalledWith(...)` | Jest | Checks what arguments were passed to a mocked function |
| `expect(fn).not.toHaveBeenCalled()` | Jest | Checks that a mocked function was never called |
| `request(app).post(...)` | Supertest | Sends a simulated `POST` request to your Express app |
| `.set(header, val)` | Supertest | Sets an HTTP header (like `Authorization` or `Cookie`) |
| `.field(k, v)` / `.attach(k, buf, opts)` | Supertest | Sends form text fields and file uploads (`multipart/form-data`) |

---

## 4. How to Run This Test File

Run all tests in the project:
```bash
npm test
```

Run *only* this test file:
```bash
npx jest tests/upload.test.js
```

Run tests automatically whenever you save a file:
```bash
npm run test:watch
```
