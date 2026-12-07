import { Router } from "express";
import { getUserPositions, getUserHistory, getAdminStats, getAdminNonce, loginAdmin, requestFaucet } from "../controllers/apiController";
import jwt from "jsonwebtoken";

export const apiRouter = Router();
const JWT_SECRET = process.env.JWT_SECRET || "default_secret";

// User routes
apiRouter.get("/user/:wallet/positions", getUserPositions);
apiRouter.get("/user/:wallet/history", getUserHistory);

// Faucet
apiRouter.post("/faucet", requestFaucet);

// Admin Auth
apiRouter.get("/admin/nonce/:wallet", getAdminNonce);
apiRouter.post("/admin/login", loginAdmin);

// Admin middleware
function requireAdmin(req: any, res: any, next: any) {
    const auth = req.headers.authorization;
    if (!auth) return res.status(401).json({ error: "No token" });
    const token = auth.split(" ")[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        if (decoded.role !== "admin") throw new Error();
        next();
    } catch (e) {
        res.status(401).json({ error: "Invalid token" });
    }
}

apiRouter.get("/admin/stats", requireAdmin, getAdminStats);
