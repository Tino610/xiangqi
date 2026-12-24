const std = @import("std");
const core = @import("eleeye.zig");
const evaluation = @import("evaluate.zig");

pub const ProgressFn = *const fn (depth: u32, score: i32, nodes: u32, has_best: bool, move: core.Move) void;

pub const SearchLimits = struct {
    depth: u32 = 4,
    nodes: u32 = 1000000,
    use_hash: bool = true,
    use_check_extension: bool = true,
    use_history: bool = true,
    use_persistent_check: bool = true,
    progress: ?ProgressFn = null,
};

pub const PV = struct {
    items: [core.max_pv]core.Move = undefined,
    len: usize = 0,
};

pub const max_root_moves = 16;
pub const RootMove = struct {
    move: core.Move = .{},
    score: i32 = 0,
};

pub const TraceEntry = struct {
    depth: u32 = 0,
    score: i32 = 0,
    nodes: u32 = 0,
    has_best_move: bool = false,
    best_move: core.Move = .{},
};

pub const SearchResult = struct {
    has_best_move: bool = false,
    best_move: core.Move = .{},
    pv: PV = .{},
    score: i32 = 0,
    depth: u32 = 0,
    nodes: u32 = 0,
    completed: bool = false,
    trace: [core.max_pv]TraceEntry = undefined,
    trace_len: usize = 0,
    root_moves: [max_root_moves]RootMove = undefined,
    root_len: usize = 0,
    root_truncated: bool = false,
};

const Scored = struct {
    score: i32 = -core.infinity,
    pv: PV = .{},
    has_best: bool = false,
    best_move: core.Move = .{},
};

const SearchError = error{StopSearch};
const tt_size = 4096;

const TTEntry = struct {
    key: u64 = 0,
    depth: i32 = 0,
    score: i32 = 0,
    flag: u8 = 0,
    best_move: core.Move = .{},
    used: bool = false,
};

fn pvAppend(pv: *PV, move: core.Move) void {
    if (pv.len >= core.max_pv) return;
    pv.items[pv.len] = move;
    pv.len += 1;
}

fn sameMove(left: core.Move, right: core.Move) bool {
    return left.from.row == right.from.row and left.from.col == right.from.col and
        left.to.row == right.to.row and left.to.col == right.to.col;
}

fn pieceValue(kind: core.PieceType) i32 {
    return switch (kind) {
        .general => 0,
        .advisor, .elephant => 1,
        .horse, .cannon => 3,
        .rook => 4,
        .pawn => 2,
    };
}

fn mixHistory(key: u64, count: u32) u64 {
    if (count == 0) return 0;
    var hash = key ^ 1469598103934665603;
    hash *%= 1099511628211;
    hash ^= @as(u64, count) + 0x9e3779b97f4a7c15;
    hash *%= 1099511628211;
    return hash;
}

const SearchContext = struct {
    board: core.Board,
    side: core.Side,
    history: core.History,
    limits: SearchLimits,
    nodes: u32 = 0,
    tt: [tt_size]TTEntry = undefined,
    history_hash: u64 = 0,
    killers: [core.max_pv][2]core.Move = undefined,
    killer_valid: [core.max_pv][2]bool = undefined,
    history_table: [core.rows * core.cols * core.rows * core.cols]i32 = undefined,
    root_hint: ?core.Move = null,
    root_moves: [max_root_moves]RootMove = undefined,
    root_len: usize = 0,
    root_seen: usize = 0,
    root_truncated: bool = false,
    check_streak: [2]u32 = .{ 0, 0 },

    fn tick(self: *SearchContext) SearchError!void {
        self.nodes += 1;
        if (self.limits.nodes > 0 and self.nodes > self.limits.nodes) return error.StopSearch;
    }

    fn terminalScore(self: *const SearchContext, ply: u32) ?i32 {
        if (!core.hasAnyLegalMove(&self.board, self.side)) {
            return -core.mate_value + @as(i32, @intCast(ply));
        }
        const key = core.positionHash(&self.board, self.side);
        if (self.history.count(key) >= 3) {
            if (!self.limits.use_persistent_check) return 0;
            const side_index: usize = if (self.side == .red) 0 else 1;
            const other_index: usize = if (self.side == .red) 1 else 0;
            const side_streak = self.check_streak[side_index];
            const other_streak = self.check_streak[other_index];
            if (side_streak >= 3 and other_streak < 3) return core.mate_value - 100 - @as(i32, @intCast(ply));
            if (other_streak >= 3 and side_streak < 3) return -core.mate_value + 100 + @as(i32, @intCast(ply));
            return 0;
        }
        return null;
    }

    fn legalMovesAll(self: *const SearchContext) core.MoveList {
        return core.legalMovesAll(&self.board, self.side);
    }

    fn changeHistory(self: *SearchContext, key: u64, old_count: u32, new_count: u32) void {
        self.history_hash ^= mixHistory(key, old_count) ^ mixHistory(key, new_count);
    }

    fn doMove(self: *SearchContext, move: core.Move) ?core.Piece {
        const fr: usize = @intCast(move.from.row);
        const fc: usize = @intCast(move.from.col);
        const tr: usize = @intCast(move.to.row);
        const tc: usize = @intCast(move.to.col);
        const captured = self.board[tr][tc];
        self.board[tr][tc] = self.board[fr][fc];
        self.board[fr][fc] = null;
        self.side = core.opposite(self.side);
        const key = core.positionHash(&self.board, self.side);
        const old_count = self.history.count(key);
        self.changeHistory(key, old_count, old_count + 1);
        self.history.add(key);
        const giver = core.opposite(self.side);
        const giver_index: usize = if (giver == .red) 0 else 1;
        if (core.inCheck(&self.board, self.side)) {
            self.check_streak[giver_index] += 1;
        } else {
            self.check_streak[giver_index] = 0;
        }
        return captured;
    }

    fn undoMove(self: *SearchContext, move: core.Move, captured: ?core.Piece, old_streak: [2]u32) void {
        const key = core.positionHash(&self.board, self.side);
        const old_count = self.history.count(key);
        if (old_count > 0) self.changeHistory(key, old_count, old_count - 1);
        self.history.remove(key);
        self.check_streak = old_streak;
        self.side = core.opposite(self.side);
        const fr: usize = @intCast(move.from.row);
        const fc: usize = @intCast(move.from.col);
        const tr: usize = @intCast(move.to.row);
        const tc: usize = @intCast(move.to.col);
        self.board[fr][fc] = self.board[tr][tc];
        self.board[tr][tc] = captured;
    }

    fn evaluate(self: *const SearchContext) i32 {
        return evaluation.evaluate(&self.board, self.side);
    }

    fn moveIndex(move: core.Move) usize {
        const from = @as(usize, @intCast(move.from.row)) * core.cols + @as(usize, @intCast(move.from.col));
        const to = @as(usize, @intCast(move.to.row)) * core.cols + @as(usize, @intCast(move.to.col));
        return from * (core.rows * core.cols) + to;
    }

    fn recordKiller(self: *SearchContext, ply: u32, move: core.Move, depth: i32) void {
        if (!self.limits.use_history or ply >= core.max_pv) return;
        const p: usize = @intCast(ply);
        self.killers[p][1] = self.killers[p][0];
        self.killer_valid[p][1] = self.killer_valid[p][0];
        self.killers[p][0] = move;
        self.killer_valid[p][0] = true;
        const index = moveIndex(move);
        self.history_table[index] = @min(100000, self.history_table[index] + depth * depth);
    }

    fn moveOrderValue(self: *const SearchContext, move: core.Move, ply: u32, hint: ?core.Move) i32 {
        if (hint) |hinted| if (sameMove(move, hinted)) return 1000000;
        if (ply == 0) {
            if (self.root_hint) |hinted| if (sameMove(move, hinted)) return 1100000;
        }
        const p: usize = @intCast(ply);
        if (p < core.max_pv) {
            if (self.killer_valid[p][0] and sameMove(move, self.killers[p][0])) return 90000;
            if (self.killer_valid[p][1] and sameMove(move, self.killers[p][1])) return 80000;
        }
        const captured = self.board[@intCast(move.to.row)][@intCast(move.to.col)];
        var value = self.history_table[moveIndex(move)];
        value = @max(-10000, @min(10000, value));
        if (captured) |piece| value += 100000 + pieceValue(piece.kind) * 100;
        return value;
    }

    fn orderMoves(self: *const SearchContext, moves: *core.MoveList, ply: u32, hint: ?core.Move) void {
        var i: usize = 1;
        while (i < moves.len) : (i += 1) {
            const current = moves.items[i];
            const current_value = self.moveOrderValue(current, ply, hint);
            var j = i;
            while (j > 0 and self.moveOrderValue(moves.items[j - 1], ply, hint) < current_value) : (j -= 1) {
                moves.items[j] = moves.items[j - 1];
            }
            moves.items[j] = current;
        }
    }

    fn ttKey(self: *const SearchContext, ply: u32) u64 {
        var key = core.positionHash(&self.board, self.side);
        key ^= self.history_hash;
        key +%= @as(u64, ply) *% 0x9e3779b97f4a7c15;
        return key;
    }

    fn probeTT(self: *const SearchContext, depth: i32, alpha: i32, beta: i32, ply: u32) ?Scored {
        if (!self.limits.use_hash) return null;
        const key = self.ttKey(ply);
        const index: usize = @intCast(key & (tt_size - 1));
        const entry = &self.tt[index];
        if (!entry.used or entry.key != key or entry.depth < depth) return null;
        if (entry.flag == 0 or (entry.flag == 1 and entry.score >= beta) or
            (entry.flag == 2 and entry.score <= alpha))
        {
            return .{ .score = entry.score, .has_best = true, .best_move = entry.best_move };
        }
        return null;
    }

    fn storeTT(self: *SearchContext, depth: i32, alpha: i32, beta: i32, ply: u32, best: *const Scored) void {
        if (!self.limits.use_hash or !best.has_best) return;
        const key = self.ttKey(ply);
        const index: usize = @intCast(key & (tt_size - 1));
        const flag: u8 = if (best.score <= alpha) 2 else if (best.score >= beta) 1 else 0;
        self.tt[index] = .{
            .key = key,
            .depth = depth,
            .score = best.score,
            .flag = flag,
            .best_move = best.best_move,
            .used = true,
        };
    }

    fn quiesce(self: *SearchContext, alpha_input: i32, beta: i32, ply: u32) SearchError!i32 {
        try self.tick();
        if (self.terminalScore(ply)) |score| return score;
        const stand_pat = self.evaluate();
        if (stand_pat >= beta) return stand_pat;
        var alpha = alpha_input;
        if (stand_pat > alpha) alpha = stand_pat;
        if (ply >= core.max_pv) return stand_pat;
        var moves = self.legalMovesAll();
        if (!core.inCheck(&self.board, self.side)) {
            var captures = core.MoveList{};
            for (moves.items[0..moves.len]) |move| {
                if (self.board[@intCast(move.to.row)][@intCast(move.to.col)] != null) captures.append(move);
            }
            moves = captures;
        }
        self.orderMoves(&moves, ply, null);
        var best = stand_pat;
        for (moves.items[0..moves.len]) |move| {
            const old_streak = self.check_streak;
            const captured = self.doMove(move);
            const child = try self.quiesce(-beta, -alpha, ply + 1);
            const score = -child;
            self.undoMove(move, captured, old_streak);
            if (score > best) best = score;
            if (score > alpha) alpha = score;
            if (alpha >= beta) break;
        }
        return best;
    }

    fn recordRootMove(self: *SearchContext, move: core.Move, score: i32) void {
        self.root_seen += 1;
        if (self.root_seen > max_root_moves) self.root_truncated = true;
        if (self.root_len < max_root_moves) {
            self.root_moves[self.root_len] = .{ .move = move, .score = score };
            self.root_len += 1;
        } else {
            if (score <= self.root_moves[max_root_moves - 1].score) return;
            self.root_moves[max_root_moves - 1] = .{ .move = move, .score = score };
        }
        var index = self.root_len - 1;
        while (index > 0 and self.root_moves[index - 1].score < self.root_moves[index].score) {
            std.mem.swap(RootMove, &self.root_moves[index - 1], &self.root_moves[index]);
            index -= 1;
        }
    }

    fn alphaBeta(self: *SearchContext, depth: i32, alpha_input: i32, beta: i32, ply: u32) SearchError!Scored {
        try self.tick();
        if (self.terminalScore(ply)) |score| return .{ .score = score };
        if (depth <= 0) return .{ .score = try self.quiesce(alpha_input, beta, ply) };
        const original_alpha = alpha_input;
        const original_beta = beta;
        if (ply != 0) {
            if (self.probeTT(depth, alpha_input, beta, ply)) |hit| return hit;
        }
        var alpha = alpha_input;
        var moves = self.legalMovesAll();
        if (moves.len == 0) return .{ .score = -core.mate_value + @as(i32, @intCast(ply)) };
        var hint: ?core.Move = null;
        if (ply == 0) hint = self.root_hint;
        self.orderMoves(&moves, ply, hint);
        var best = Scored{};
        var first = true;
        for (moves.items[0..moves.len]) |move| {
            const old_streak = self.check_streak;
            const captured = self.doMove(move);
            const gives_check = core.inCheck(&self.board, self.side);
            const next_depth = if (self.limits.use_check_extension and gives_check and ply + 1 < core.max_pv)
                depth
            else
                depth - 1;
            var child: Scored = undefined;
            var score: i32 = 0;
            if (first) {
                child = try self.alphaBeta(next_depth, -beta, -alpha, ply + 1);
                score = -child.score;
            } else {
                child = try self.alphaBeta(next_depth, -alpha - 1, -alpha, ply + 1);
                score = -child.score;
                if (score > alpha and score < beta) {
                    child = try self.alphaBeta(next_depth, -beta, -alpha, ply + 1);
                    score = -child.score;
                }
            }
            self.undoMove(move, captured, old_streak);
            if (ply == 0) self.recordRootMove(move, score);
            if (score > best.score) {
                best.score = score;
                best.has_best = true;
                best.best_move = move;
                best.pv.len = 0;
                pvAppend(&best.pv, move);
                for (child.pv.items[0..child.pv.len]) |pv_move| pvAppend(&best.pv, pv_move);
            }
            if (score > alpha) alpha = score;
            if (alpha >= beta) {
                if (!gives_check) self.recordKiller(ply, move, depth);
                break;
            }
            first = false;
        }
        if (ply != 0) self.storeTT(depth, original_alpha, original_beta, ply, &best);
        return best;
    }

    fn run(self: *SearchContext) SearchResult {
        for (&self.tt) |*entry| entry.* = .{};
        @memset(self.history_table[0..], 0);
        for (&self.killers) |*pair| pair.* = .{ .{}, .{} };
        for (&self.killer_valid) |*pair| pair.* = .{ false, false };
        self.history_hash = 0;
        for (self.history.entries[0..self.history.len]) |entry| {
            self.history_hash ^= mixHistory(entry.key, entry.count);
        }
        var result = SearchResult{};
        var best = Scored{};
        var completed_depth: u32 = 0;
        var stopped = false;
        const max_depth = @min(self.limits.depth, core.max_pv);
        var depth: u32 = 1;
        iterations: while (depth <= max_depth) : (depth += 1) {
            self.root_len = 0;
            self.root_seen = 0;
            self.root_truncated = false;
            const current = self.alphaBeta(@intCast(depth), -core.infinity, core.infinity, 0) catch {
                stopped = true;
                break :iterations;
            };
            best = current;
            completed_depth = depth;
            result.root_len = self.root_len;
            result.root_truncated = self.root_truncated;
            for (self.root_moves[0..self.root_len], 0..) |entry, index| {
                result.root_moves[index] = entry;
            }
            if (result.trace_len < core.max_pv) {
                result.trace[result.trace_len] = .{
                    .depth = depth,
                    .score = best.score,
                    .nodes = self.nodes,
                    .has_best_move = best.has_best,
                    .best_move = best.best_move,
                };
                result.trace_len += 1;
            }
            if (self.limits.progress) |progress| {
                progress(depth, best.score, self.nodes, best.has_best, best.best_move);
            }
            self.root_hint = best.best_move;
            const magnitude = if (best.score < 0) -best.score else best.score;
            if (magnitude >= core.mate_value - 100) break;
        }
        result.has_best_move = best.has_best;
        if (best.has_best) result.best_move = best.best_move;
        result.pv = best.pv;
        if (result.has_best_move and result.pv.len == 0) pvAppend(&result.pv, result.best_move);
        result.score = if (best.has_best) best.score else 0;
        result.depth = completed_depth;
        result.nodes = self.nodes;
        result.completed = !stopped and completed_depth > 0;
        return result;
    }
};

pub fn searchEngine(engine: *const core.Engine, limits: SearchLimits) SearchResult {
    var context = SearchContext{
        .board = engine.board,
        .side = engine.turn,
        .history = engine.history,
        .limits = limits,
    };
    var replay = engine.start_board;
    var replay_side = engine.side0;
    for (engine.moves[0..engine.move_len]) |move| {
        const fr: usize = @intCast(move.from.row);
        const fc: usize = @intCast(move.from.col);
        const tr: usize = @intCast(move.to.row);
        const tc: usize = @intCast(move.to.col);
        replay[tr][tc] = replay[fr][fc];
        replay[fr][fc] = null;
        replay_side = core.opposite(replay_side);
        const giver = core.opposite(replay_side);
        const giver_index: usize = if (giver == .red) 0 else 1;
        if (core.inCheck(&replay, replay_side)) {
            context.check_streak[giver_index] += 1;
        } else {
            context.check_streak[giver_index] = 0;
        }
    }
    return context.run();
}

test "enhanced search returns a legal principal variation" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const result = searchEngine(&engine, .{ .depth = 3, .nodes = 200000 });
    try std.testing.expect(result.has_best_move);
    try std.testing.expect(result.pv.len > 0);
    var replay = core.Engine{};
    try std.testing.expect(replay.resetFen(core.initial_fen));
    for (result.pv.items[0..result.pv.len]) |move| {
        try std.testing.expect(replay.applyMove(move).ok);
    }
}

test "enhanced search records iterative deepening trace" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const result = searchEngine(&engine, .{ .depth = 3, .nodes = 200000 });
    try std.testing.expect(result.trace_len > 0);
    try std.testing.expect(result.trace_len <= result.depth);
    try std.testing.expectEqual(@as(u32, 1), result.trace[0].depth);
    for (result.trace[0..result.trace_len], 1..) |entry, expected_depth| {
        try std.testing.expectEqual(@as(u32, @intCast(expected_depth)), entry.depth);
    }
}

test "enhanced search reports live progress" {
    const Probe = struct {
        var calls: usize = 0;
        fn progress(depth: u32, score: i32, nodes: u32, has_best: bool, move: core.Move) void {
            _ = depth;
            _ = score;
            _ = nodes;
            _ = has_best;
            _ = move;
            calls += 1;
        }
    };
    Probe.calls = 0;
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const result = searchEngine(&engine, .{ .depth = 3, .nodes = 200000, .progress = Probe.progress });
    try std.testing.expectEqual(result.trace_len, Probe.calls);
}

test "hash does not change fixed depth score" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const with_hash = searchEngine(&engine, .{ .depth = 3, .nodes = 300000, .use_hash = true });
    const without_hash = searchEngine(&engine, .{ .depth = 3, .nodes = 300000, .use_hash = false });
    try std.testing.expectEqual(with_hash.score, without_hash.score);
    try std.testing.expectEqual(with_hash.depth, without_hash.depth);
}

test "hash consistency with repetition history" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    for ([_][]const u8{ "b7b8", "a0a1", "b8b7", "a1a0" }) |text| {
        try std.testing.expect(engine.applyMove(core.moveFromStr(text).?).ok);
    }
    const with_hash = searchEngine(&engine, .{ .depth = 3, .nodes = 0, .use_hash = true });
    const without_hash = searchEngine(&engine, .{ .depth = 3, .nodes = 0, .use_hash = false });
    try std.testing.expectEqual(with_hash.score, without_hash.score);
    try std.testing.expectEqual(with_hash.depth, without_hash.depth);
}

test "enhanced search returns sorted root candidates" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const result = searchEngine(&engine, .{ .depth = 3, .nodes = 200000 });
    try std.testing.expect(result.root_len > 1);
    try std.testing.expect(result.root_len <= max_root_moves);
    try std.testing.expect(sameMove(result.root_moves[0].move, result.best_move));
    for (result.root_moves[0..result.root_len], 0..) |entry, index| {
        if (index > 0) try std.testing.expect(result.root_moves[index - 1].score >= entry.score);
    }
}
