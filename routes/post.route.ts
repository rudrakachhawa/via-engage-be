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
    retryPost,
} from '../controllers/post.controller';

const router = express.Router();

// igUserId goes in the query string, so ownership, token and quota are
// checked before the files are uploaded.
router.post('/', verifyFirebaseToken, mediaMiddleware, checkCanPost, uploadPostMedia, createPost);
router.get('/', verifyFirebaseToken, listPosts);
router.get('/:id', verifyFirebaseToken, getPost);
router.post('/:id/retry', verifyFirebaseToken, retryPost);
router.delete('/:id', verifyFirebaseToken, deletePost);

export default router;
