import { Request, Response, NextFunction } from "express";

/** Use after verifyFirebaseToken: only users with role ADMIN get through. */
const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if ((req as any).user?.role !== "ADMIN") {
        return res.status(403).json({ error: "Admins only", code: "FORBIDDEN" });
    }
    next();
};

export default requireAdmin;
