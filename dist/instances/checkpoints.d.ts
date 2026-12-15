import type { FsChange } from "../fs/overlay-fs.js";
export interface CheckpointSummary {
    name: string;
    createdAt: string;
    changeCount: number;
    storageBytes: number;
}
export declare function validateCheckpointName(name: string): string;
export declare function createCheckpoint(instanceName: string, checkpointName: string, changes: FsChange[]): Promise<CheckpointSummary>;
export declare function listCheckpoints(instanceName: string): Promise<CheckpointSummary[]>;
export declare function restoreCheckpoint(instanceName: string, checkpointName: string): Promise<FsChange[]>;
export declare function removeCheckpoint(instanceName: string, checkpointName: string): Promise<void>;
