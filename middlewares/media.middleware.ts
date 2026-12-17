import { Request, Response, NextFunction } from 'express';
import { loadOwnedInstaAccount } from '../lib/services/instagram/account-access.service';

const mediaMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const igUserId = req.params?.igUserId || req.body?.igUserId || req.query?.igUserId;

    if (!igUserId) {
      return res.status(400).json({ message: 'igUserId is required' });
    }

    const result = await loadOwnedInstaAccount((req as any).user.id, String(igUserId));
    if (!result.ok) {
      return result.reason === 'forbidden'
        ? res.status(403).json({ message: 'Forbidden' })
        : res.status(404).json({ message: 'Instagram account not found' });
    }

    (req as any).user.igData = result.igData;

    next();
  } catch (error) {
    return res.status(500).json({ message: 'Internal server error' });
  }
};

export default mediaMiddleware;
