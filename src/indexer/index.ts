import { ethers } from "ethers";
import { Position } from "../models/Position";
import { Transaction } from "../models/Transaction";
import { IndexerState } from "../models/IndexerState";

// Standard ABI from the contract
const STAKING_ABI = [
    "event Staked(address indexed user, uint256 indexed positionId, uint256 indexed planId, uint256 amount, uint256 startTime, uint256 endTime)",
    "event Unstaked(address indexed user, uint256 indexed positionId, uint256 principal, uint256 reward, uint256 penalty)",
    "event RewardPaid(address indexed user, uint256 indexed positionId, uint256 amount)",
    "event PenaltyApplied(address indexed user, uint256 indexed positionId, uint256 amount)",
    "event RewardsFunded(address indexed funder, uint256 amount)"
];

export async function startIndexer() {
    console.log("Starting indexer...");
    const rpcUrl = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
    const contractAddress = process.env.NEXT_PUBLIC_STAKING_PROXY_ADDRESS || process.env.STAKING_PROXY_ADDRESS;

    if (!rpcUrl || !contractAddress) {
        console.error("Missing RPC_URL or STAKING_PROXY_ADDRESS");
        return;
    }

    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const contract = new ethers.Contract(contractAddress, STAKING_ABI, provider);

    let state = await IndexerState.findOne({ contractAddress });
    let fromBlock = state ? state.lastBlock + 1 : 0;
    
    if (fromBlock < 11718000) {
        fromBlock = 11718000; // recent Sepolia block
        if (state) {
            await IndexerState.updateOne({ contractAddress }, { lastBlock: fromBlock });
        } else {
            await IndexerState.create({ contractAddress, lastBlock: fromBlock });
        }
    }

    console.log(`Syncing from block ${fromBlock}...`);

    try {
        const pastStaked = await contract.queryFilter("Staked", fromBlock, "latest");
        for (const event of pastStaked) {
            const e = event as any;
            const block = await e.getBlock();
            await Position.findOneAndUpdate(
                { positionId: Number(e.args[1]) },
                {
                    positionId: Number(e.args[1]),
                    user: e.args[0],
                    planId: Number(e.args[2]),
                    amount: e.args[3].toString(),
                    startTime: Number(e.args[4]),
                    endTime: Number(e.args[5]),
                    rewardBps: 0,
                    withdrawn: false
                },
                { upsert: true }
            );

            await Transaction.findOneAndUpdate(
                { transactionHash: e.transactionHash, logIndex: e.index },
                {
                    transactionHash: e.transactionHash,
                    blockNumber: e.blockNumber,
                    logIndex: e.index,
                    type: "STAKE",
                    user: e.args[0],
                    positionId: Number(e.args[1]),
                    amount: e.args[3].toString(),
                    timestamp: block.timestamp,
                    planId: Number(e.args[2])
                },
                { upsert: true }
            );
        }
        
        const pastUnstaked = await contract.queryFilter("Unstaked", fromBlock, "latest");
        for (const event of pastUnstaked) {
            const e = event as any;
            const block = await e.getBlock();
            await Position.findOneAndUpdate(
                { positionId: Number(e.args[1]) },
                { withdrawn: true }
            );

            await Transaction.findOneAndUpdate(
                { transactionHash: e.transactionHash, logIndex: e.index },
                {
                    transactionHash: e.transactionHash,
                    blockNumber: e.blockNumber,
                    logIndex: e.index,
                    type: "UNSTAKE",
                    user: e.args[0],
                    positionId: Number(e.args[1]),
                    amount: e.args[2].toString(),
                    timestamp: block.timestamp
                },
                { upsert: true }
            );
        }
    } catch (err) {
        console.error("Error fetching past events", err);
    }

    contract.on("Staked", async (user, positionId, planId, amount, startTime, endTime, event) => {
        try {
            const block = await event.getBlock();
            await Position.findOneAndUpdate(
                { positionId: Number(positionId) },
                {
                    positionId: Number(positionId),
                    user,
                    planId: Number(planId),
                    amount: amount.toString(),
                    startTime: Number(startTime),
                    endTime: Number(endTime),
                    rewardBps: 0, // This could be fetched or ignored, blockchain is source of truth
                    withdrawn: false
                },
                { upsert: true }
            );

            await Transaction.create({
                transactionHash: event.log.transactionHash,
                blockNumber: event.log.blockNumber,
                logIndex: event.log.index,
                type: "STAKE",
                user,
                positionId: Number(positionId),
                amount: amount.toString(),
                timestamp: block.timestamp,
                planId: Number(planId)
            });

            await updateLastBlock(contractAddress, event.log.blockNumber);
            console.log(`Indexed Staked: ${positionId} by ${user}`);
        } catch (e) {
            console.error("Error indexing Staked", e);
        }
    });

    contract.on("Unstaked", async (user, positionId, principal, reward, penalty, event) => {
        try {
            const block = await event.getBlock();
            await Position.findOneAndUpdate(
                { positionId: Number(positionId) },
                { withdrawn: true }
            );

            await Transaction.create({
                transactionHash: event.log.transactionHash,
                blockNumber: event.log.blockNumber,
                logIndex: event.log.index,
                type: "UNSTAKE",
                user,
                positionId: Number(positionId),
                amount: principal.toString(),
                timestamp: block.timestamp
            });

            await updateLastBlock(contractAddress, event.log.blockNumber);
            console.log(`Indexed Unstaked: ${positionId} by ${user}`);
        } catch (e) {
            console.error("Error indexing Unstaked", e);
        }
    });
    
    contract.on("RewardPaid", async (user, positionId, amount, event) => {
        try {
            const block = await event.getBlock();
            await Transaction.create({
                transactionHash: event.log.transactionHash,
                blockNumber: event.log.blockNumber,
                logIndex: event.log.index,
                type: "REWARD",
                user,
                positionId: Number(positionId),
                amount: amount.toString(),
                timestamp: block.timestamp
            });
            await updateLastBlock(contractAddress, event.log.blockNumber);
        } catch (e) {
            console.error("Error indexing RewardPaid", e);
        }
    });

    contract.on("PenaltyApplied", async (user, positionId, amount, event) => {
        try {
            const block = await event.getBlock();
            await Transaction.create({
                transactionHash: event.log.transactionHash,
                blockNumber: event.log.blockNumber,
                logIndex: event.log.index,
                type: "PENALTY",
                user,
                positionId: Number(positionId),
                amount: amount.toString(),
                timestamp: block.timestamp
            });
            await updateLastBlock(contractAddress, event.log.blockNumber);
        } catch (e) {
            console.error("Error indexing PenaltyApplied", e);
        }
    });

    console.log("Indexer listening to events...");
}

async function updateLastBlock(contractAddress: string, blockNumber: number) {
    await IndexerState.updateOne(
        { contractAddress },
        { $max: { lastBlock: blockNumber } }
    );
}
