export interface UpdateView {
    version: string;
    automatic: boolean | null; // null until the user decides
    state: "unsupported" | "unconfigured" | "idle" | "checking" | "current" | "downloading" |
        "ready" | "deferred" | "installing" | "failed" | "invalid" | "installFailed" | "saveFailed";
    next?: string;
    percent?: number;
    notes?: string;
}
