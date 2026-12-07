import { Request, Response } from "express";
import { Position } from "../models/Position";
import { Transaction } from "../models/Transaction";
import { ethers } from "ethers";
import jwt from "jsonwebtoken";

const ADMIN_WALLET_ADDRESS = (process.env.ADMIN_WALLET_ADDRESS || process.env.NEXT_PUBLIC_ADMIN_WALLET || "0x8A92eE482620685d24Ea0DB581677e9379Cd2390").toLowerCase();
const JWT_SECRET = process.env.JWT_SECRET || "default_secret";

// A simple in-memory nonce store for admin auth (in prod, use Redis or DB)
const nonces: { [wallet: string]: string } = {};

export async function getUserPositions(req: Request, res: Response) {
    try {
        const wallet = String(req.params.wallet).toLowerCase();
        const positions = await Position.find({ user: new RegExp(`^${wallet}$`, "i") }).lean();
        
        const planRates: any = {
            1: { rewardBps: 100, penaltyBps: 5000 },
            2: { rewardBps: 250, penaltyBps: 2500 },
            3: { rewardBps: 500, penaltyBps: 2000 },
            4: { rewardBps: 750, penaltyBps: 1500 },
            5: { rewardBps: 1000, penaltyBps: 1000 },
        };

        const mapped = positions.map(p => ({
            ...p,
            rewardBps: planRates[p.planId]?.rewardBps || 0,
            penaltyBps: planRates[p.planId]?.penaltyBps || 0,
        }));
        
        res.json(mapped);
    } catch (e) {
        res.status(500).json({ error: "Internal server error" });
    }
}

export async function getUserHistory(req: Request, res: Response) {
    try {
        const wallet = String(req.params.wallet).toLowerCase();
        const txs = await Transaction.find({ user: new RegExp(`^${wallet}$`, "i") }).sort({ timestamp: -1 });
        res.json(txs);
    } catch (e) {
        res.status(500).json({ error: "Internal server error" });
    }
}

export async function getAdminNonce(req: Request, res: Response) {
    try {
        const wallet = String(req.params.wallet).toLowerCase();
        if (wallet !== ADMIN_WALLET_ADDRESS) {
            return res.status(403).json({ error: "Not authorized" });
        }
        const nonce = Math.floor(Math.random() * 1000000).toString();
        nonces[wallet] = nonce;
        res.json({ nonce });
    } catch (e) {
        res.status(500).json({ error: "Internal server error" });
    }
}

export async function loginAdmin(req: Request, res: Response) {
    try {
        const { wallet, signature } = req.body;
        const normalizedWallet = wallet.toLowerCase();
        if (normalizedWallet !== ADMIN_WALLET_ADDRESS) {
            return res.status(403).json({ error: "Not authorized" });
        }

        const nonce = nonces[normalizedWallet];
        if (!nonce) {
            return res.status(400).json({ error: "Nonce not found" });
        }

        const message = `Sign this message to authenticate as Admin. Nonce: ${nonce}`;
        const recoveredAddress = ethers.verifyMessage(message, signature).toLowerCase();

        if (recoveredAddress !== normalizedWallet) {
            return res.status(401).json({ error: "Invalid signature" });
        }

        // Clean up nonce
        delete nonces[normalizedWallet];

        const token = jwt.sign({ role: "admin" }, JWT_SECRET, { expiresIn: "1h" });
        res.json({ token });
    } catch (e) {
        res.status(500).json({ error: "Internal server error" });
    }
}

export async function getAdminStats(req: Request, res: Response) {
    try {
        const totalUsers = (await Position.distinct("user")).length;
        const activePositions = await Position.countDocuments({ withdrawn: false });
        const maturedPositions = await Position.countDocuments({ withdrawn: true }); // Approximate
        const totalTxs = await Transaction.countDocuments();
        
        // Sums
        const stakeTxs = await Transaction.find({ type: "STAKE" });
        const totalStaked = stakeTxs.reduce((acc, tx) => acc + BigInt(tx.amount || "0"), 0n).toString();
        
        const rewardTxs = await Transaction.find({ type: "REWARD" });
        const totalRewardsPaid = rewardTxs.reduce((acc, tx) => acc + BigInt(tx.amount || "0"), 0n).toString();

        const penaltyTxs = await Transaction.find({ type: "PENALTY" });
        const totalPenalties = penaltyTxs.reduce((acc, tx) => acc + BigInt(tx.amount || "0"), 0n).toString();

        res.json({
            totalUsers,
            activePositions,
            maturedPositions,
            totalTxs,
            totalStaked,
            totalRewardsPaid,
            totalPenalties
        });
    } catch (e) {
        res.status(500).json({ error: "Internal server error" });
    }
}

const faucetLimits: { [wallet: string]: number } = {};

export async function requestFaucet(req: Request, res: Response) {
    try {
        const { wallet } = req.body;
        if (!wallet) return res.status(400).json({ error: "Wallet required" });
        
        const normalized = wallet.toLowerCase();
        
        // Check 24h limit
        const now = Date.now();
        if (faucetLimits[normalized] && now - faucetLimits[normalized] < 24 * 60 * 60 * 1000) {
            return res.status(429).json({ error: "You can only request tokens once per 24 hours." });
        }

        const pk = process.env.ADMIN_PRIVATE_KEY;
        const rpcUrl = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
        const tokenAddress = process.env.NEXT_PUBLIC_HT_TOKEN_ADDRESS;
        
        if (!pk || !tokenAddress) {
            return res.status(500).json({ error: "Faucet not configured" });
        }

        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const walletObj = new ethers.Wallet(pk, provider);
        
        // Simple ERC20 ABI for transfer
        const abi = ["function transfer(address to, uint256 amount) returns (bool)"];
        const contract = new ethers.Contract(tokenAddress, abi, walletObj);

        // Send 1000 HT
        const tx = await contract.transfer(wallet, ethers.parseEther("1000"));
        await tx.wait();

        faucetLimits[normalized] = now;
        res.json({ success: true, txHash: tx.hash });
    } catch (e: any) {
        console.error("Faucet error:", e);
        res.status(500).json({ error: e.reason || e.message || "Transaction failed" });
    }
}
