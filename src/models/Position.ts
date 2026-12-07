import mongoose from "mongoose";

const positionSchema = new mongoose.Schema({
    positionId: { type: Number, required: true, unique: true },
    user: { type: String, required: true, index: true },
    planId: { type: Number, required: true },
    amount: { type: String, required: true }, // Store as string for BigInt/ethers representation
    startTime: { type: Number, required: true },
    endTime: { type: Number, required: true },
    rewardBps: { type: Number, required: true },
    withdrawn: { type: Boolean, default: false }
});

export const Position = mongoose.model("Position", positionSchema);
