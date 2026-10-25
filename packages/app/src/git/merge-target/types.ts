export interface MergeTargetControl {
  serverId: string;
  cwd: string;
  currentBranch: string | null;
  branch: string;
  available: boolean;
  hasCommitsToMerge: boolean | null;
  error: string | null;
  refresh: () => void;
  onSelect: (branch: string) => void;
}
