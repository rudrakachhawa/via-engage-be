import { Request, Response, NextFunction } from 'express';
import { loadAutomationWithAccount } from '../lib/services/instagram/account-access.service';

// Not mounted on any route. Kept with its original behavior, which doesn't
// check that the automation belongs to the signed-in user.
const NOT_FOUND_MESSAGES = {
  not_found: 'Automation not found',
  no_account: 'No instagram account linked with automation',
  account_not_found: 'Instagram account not found',
} as const;

const automationMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const automationId = req.params?.automationId || req.body?.automationId || req.query?.automationId;

    if (!automationId) {
      return res.status(400).json({ message: 'automationId is required' });
    }

    const result = await loadAutomationWithAccount(null, String(automationId));
    if (!result.ok) {
      return res.status(404).json({ message: NOT_FOUND_MESSAGES[result.reason] });
    }

    (req as any).user.igData = result.igData;
    (req as any).user.automation = result.automation;

    next();
  } catch (error) {
    return res.status(500).json({ message: 'Internal server error' });
  }
};

export default automationMiddleware
