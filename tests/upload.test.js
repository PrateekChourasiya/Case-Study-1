// Set test environment variables before importing the Express app
process.env.NODE_ENV = 'test';
process.env.JWT_KEY = 'test-jwt-secret-key';
process.env.MAX_FILE_SIZE_MB = '1';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

// Mock external dependencies BEFORE importing app so controllers/middleware use mocks
jest.mock('../models/user', () => ({
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn()
}));

jest.mock('../models/file', () => ({
    create: jest.fn()
}));

jest.mock('../utils/s3Helper', () => ({
    uploadToS3: jest.fn(),
    deleteFromS3: jest.fn(),
    getPresignedDownloadUrl: jest.fn()
}));

const app = require('../index');
const User = require('../models/user');
const File = require('../models/file');
const { uploadToS3 } = require('../utils/s3Helper');

describe('POST /api/file/upload', () => {
    const mockUserId = new mongoose.Types.ObjectId().toString();
    const mockFileId = new mongoose.Types.ObjectId().toString();
    let validToken;

    beforeEach(() => {
        validToken = jwt.sign({ _id: mockUserId }, process.env.JWT_KEY, { expiresIn: '1h' });

        // Default authenticated user lookup
        User.findById.mockResolvedValue({
            _id: mockUserId,
            email: 'tester@example.com'
        });
        User.findByIdAndUpdate.mockResolvedValue({ _id: mockUserId });
    });

    test('uploads a valid file with Bearer token and custom display name (201)', async () => {
        const fileBuffer = Buffer.from('fake-png-content');
        uploadToS3.mockResolvedValue({
            s3Key: 'images/173200123-abc123.png',
            uniqueName: '173200123-abc123.png'
        });

        const createdFileDoc = {
            _id: mockFileId,
            name: 'My Avatar',
            originalName: 'avatar.png',
            systemFilename: '173200123-abc123.png',
            category: 'images',
            type: 'image/png',
            extension: '.png',
            size: fileBuffer.length,
            s3Key: 'images/173200123-abc123.png',
            uploaded_by: mockUserId
        };
        File.create.mockResolvedValue(createdFileDoc);

        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .field('name', '  My Avatar  ')
            .attach('file', fileBuffer, { filename: 'avatar.png', contentType: 'image/png' });

        expect(res.statusCode).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toBe('File uploaded successfully to S3.');
        expect(res.body.data.file).toMatchObject({
            _id: mockFileId,
            name: 'My Avatar',
            originalName: 'avatar.png',
            category: 'images',
            s3Key: 'images/173200123-abc123.png'
        });

        expect(uploadToS3).toHaveBeenCalledTimes(1);
        expect(uploadToS3).toHaveBeenCalledWith(
            expect.objectContaining({
                originalname: 'avatar.png',
                mimetype: 'image/png'
            }),
            'images'
        );

        expect(File.create).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'My Avatar',
                originalName: 'avatar.png',
                systemFilename: '173200123-abc123.png',
                category: 'images',
                extension: '.png',
                s3Key: 'images/173200123-abc123.png',
                uploaded_by: mockUserId
            })
        );

        expect(User.findByIdAndUpdate).toHaveBeenCalledWith(mockUserId, {
            $push: { filesUploaded: mockFileId },
            $inc: { filesUploadedCount: 1 }
        });
    });

    test('falls back to original filename when name is omitted and accepts token cookie (201)', async () => {
        const pdfBuffer = Buffer.from('%PDF-1.4 test content');
        uploadToS3.mockResolvedValue({
            s3Key: 'pdf/173200456-def456.pdf',
            uniqueName: '173200456-def456.pdf'
        });

        const createdFileDoc = {
            _id: mockFileId,
            name: 'report.pdf',
            originalName: 'report.pdf',
            systemFilename: '173200456-def456.pdf',
            category: 'pdf',
            type: 'application/pdf',
            extension: '.pdf',
            size: pdfBuffer.length,
            s3Key: 'pdf/173200456-def456.pdf',
            uploaded_by: mockUserId
        };
        File.create.mockResolvedValue(createdFileDoc);

        const res = await request(app)
            .post('/api/file/upload')
            .set('Cookie', [`token=${validToken}`])
            .attach('file', pdfBuffer, { filename: 'report.pdf', contentType: 'application/pdf' });

        expect(res.statusCode).toBe(201);
        expect(res.body.success).toBe(true);
        expect(File.create).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'report.pdf',
                originalName: 'report.pdf',
                category: 'pdf'
            })
        );
    });

    test('returns 401 when no authentication token is provided', async () => {
        const res = await request(app)
            .post('/api/file/upload')
            .attach('file', Buffer.from('hello'), 'hello.txt');

        expect(res.statusCode).toBe(401);
        expect(res.body).toMatchObject({
            success: false,
            message: 'Authentication required. Please log in.'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
    });

    test('returns 401 when the JWT is invalid or tampered with', async () => {
        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', 'Bearer invalid.jwt.token')
            .attach('file', Buffer.from('hello'), 'hello.txt');

        expect(res.statusCode).toBe(401);
        expect(res.body).toMatchObject({
            success: false,
            message: 'Invalid token. Please log in again.'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
    });

    test('returns 401 when authenticated user no longer exists in database', async () => {
        User.findById.mockResolvedValue(null);

        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .attach('file', Buffer.from('hello'), 'hello.txt');

        expect(res.statusCode).toBe(401);
        expect(res.body).toMatchObject({
            success: false,
            message: 'User not found. Please log in again.'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
    });

    test('returns 400 when no file is attached to the request', async () => {
        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .send({ name: 'Missing file' });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
            success: false,
            message: 'No file provided. Please attach a file under field name "file".'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
    });

    test('returns 400 when file is uploaded under an unexpected field name', async () => {
        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .attach('document', Buffer.from('hello'), 'hello.txt');

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
            success: false,
            message: "Unexpected file field. Please upload using field name 'file'."
        });
        expect(uploadToS3).not.toHaveBeenCalled();
    });

    test('returns 400 when uploading a prohibited file type (.exe)', async () => {
        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .attach('file', Buffer.from('MZ-binary'), {
                filename: 'malware.exe',
                contentType: 'application/x-msdownload'
            });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
            success: false,
            message: 'This file type is prohibited for security reasons.'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
        expect(File.create).not.toHaveBeenCalled();
    });

    test('returns 400 when uploaded file exceeds MAX_FILE_SIZE_MB limit', async () => {
        const oversizedBuffer = Buffer.alloc(1024 * 1024 + 10); // > 1 MB test limit

        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .attach('file', oversizedBuffer, { filename: 'large.txt', contentType: 'text/plain' });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
            success: false,
            message: 'File too large. Maximum allowed size is 1 MB.'
        });
        expect(uploadToS3).not.toHaveBeenCalled();
        expect(File.create).not.toHaveBeenCalled();
    });

    test('returns 500 and skips DB writes if S3 upload fails', async () => {
        uploadToS3.mockRejectedValue(new Error('S3 service unavailable'));

        const res = await request(app)
            .post('/api/file/upload')
            .set('Authorization', `Bearer ${validToken}`)
            .attach('file', Buffer.from('hello'), { filename: 'notes.txt', contentType: 'text/plain' });

        expect(res.statusCode).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toBe('S3 service unavailable');
        expect(File.create).not.toHaveBeenCalled();
        expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
    });
});
