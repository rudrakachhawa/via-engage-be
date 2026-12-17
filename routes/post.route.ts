import express from 'express';
import verifyFirebaseToken from '../middlewares/user.middleware';
import mediaMiddleware from '../middlewares/media.middleware';
import uploadPostMedia from '../middlewares/upload.middleware';
import {
    checkCanPost,
    createPost,
    deletePost,
    getPost,
    listPosts,
    publishScheduledNow,
    retryPost,
    updateScheduledPost,
} from '../controllers/post.controller';

const router = express.Router();

// igUserId and scheduledFor go in the query string, so ownership, token,
// quota and schedule limits are checked before the files are uploaded.
router.post('/', verifyFirebaseToken, mediaMiddleware, checkCanPost, uploadPostMedia, createPost);
router.get('/', verifyFirebaseToken, listPosts);
router.get('/:id', verifyFirebaseToken, getPost);
router.post('/:id/retry', verifyFirebaseToken, retryPost);
router.patch('/:id', verifyFirebaseToken, updateScheduledPost);
router.post('/:id/publish-now', verifyFirebaseToken, publishScheduledNow);
router.delete('/:id', verifyFirebaseToken, deletePost);

export default router;
