const std = @import("std");
const core = @import("eleeye.zig");

pub const SearchLimits = struct {
    depth: u32 = 4,
    nodes: u32 = 1000000,
};

pub const PV = struct {
    items: [core.max_pv]core.Move = undefined,
    len: usize = 0,
};

pub const SearchResult = struct {
    has_best_move: bool = false,
    best_move: core.Move = .{},
    pv: PV = .{},
    score: i32 = 0,
    depth: u32 = 0,
    nodes: u32 = 0,
    completed: bool = false,
};

const Scored = struct {
    score: i32 = -core.infinity,
    pv: PV = .{},
    has_best: bool = false,
};

const SearchError = error{StopSearch};

fn pvAppend(pv: *PV, move: core.Move) void {
    if (pv.len >= core.max_pv) return;
    pv.items[pv.len] = move;
    pv.len += 1;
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

const SearchContext = struct {
    board: core.Board,
    side: core.Side,
    history: core.History,
    limits: SearchLimits,
    nodes: u32 = 0,

    fn tick(self: *SearchContext) SearchError!void {
        self.nodes += 1;
        if (self.limits.nodes > 0 and self.nodes > self.limits.nodes) return error.StopSearch;
    }

    fn terminalScore(self: *const SearchContext, ply: u32) ?i32 {
        if (!core.hasAnyLegalMove(&self.board, self.side)) {
            return -core.mate_value + @as(i32, @intCast(ply));
        }
        const key = core.positionHash(&self.board, self.side);
        if (self.history.count(key) >= 3) return 0;
        return null;
    }

    fn legalMovesAll(self: *const SearchContext) core.MoveList {
        return core.legalMovesAll(&self.board, self.side);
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
        self.history.add(core.positionHash(&self.board, self.side));
        return captured;
    }

    fn undoMove(self: *SearchContext, move: core.Move, captured: ?core.Piece) void {
        const key = core.positionHash(&self.board, self.side);
        self.history.remove(key);
        self.side = core.opposite(self.side);
        const fr: usize = @intCast(move.from.row);
        const fc: usize = @intCast(move.from.col);
        const tr: usize = @intCast(move.to.row);
        const tc: usize = @intCast(move.to.col);
        self.board[fr][fc] = self.board[tr][tc];
        self.board[tr][tc] = captured;
    }

    fn evaluate(self: *const SearchContext) i32 {
        var score: i32 = 0;
        for (0..core.rows) |row| {
            for (0..core.cols) |col| {
                if (self.board[row][col]) |piece| {
                    var value = pieceValue(piece.kind);
                    if (piece.kind == .pawn) {
                        const advance: i32 = if (piece.side == .red)
                            @max(0, 6 - @as(i32, @intCast(row)))
                        else
                            @max(0, @as(i32, @intCast(row)) - 3);
                        value += advance;
                    }
                    score += if (piece.side == self.side) value else -value;
                }
            }
        }
        if (core.inCheck(&self.board, self.side)) score -= 20;
        if (core.inCheck(&self.board, core.opposite(self.side))) score += 20;
        score += 5;
        return score;
    }

    fn moveOrderValue(self: *const SearchContext, move: core.Move) i32 {
        const piece = self.board[@intCast(move.to.row)][@intCast(move.to.col)] orelse return 0;
        return pieceValue(piece.kind) + 1;
    }

    fn orderMoves(self: *const SearchContext, moves: *core.MoveList) void {
        var i: usize = 1;
        while (i < moves.len) : (i += 1) {
            const current = moves.items[i];
            const current_value = self.moveOrderValue(current);
            var j = i;
            while (j > 0 and self.moveOrderValue(moves.items[j - 1]) < current_value) : (j -= 1) {
                moves.items[j] = moves.items[j - 1];
            }
            moves.items[j] = current;
        }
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
        self.orderMoves(&moves);
        var best = stand_pat;
        for (moves.items[0..moves.len]) |move| {
            const captured = self.doMove(move);
            const child = try self.quiesce(-beta, -alpha, ply + 1);
            const score = -child;
            self.undoMove(move, captured);
            if (score > best) best = score;
            if (score > alpha) alpha = score;
            if (alpha >= beta) break;
        }
        return best;
    }

    fn alphaBeta(self: *SearchContext, depth: i32, alpha_input: i32, beta: i32, ply: u32) SearchError!Scored {
        try self.tick();
        if (self.terminalScore(ply)) |score| return .{ .score = score };
        if (depth <= 0) return .{ .score = try self.quiesce(alpha_input, beta, ply) };
        var alpha = alpha_input;
        var moves = self.legalMovesAll();
        if (moves.len == 0) return .{ .score = -core.mate_value + @as(i32, @intCast(ply)) };
        self.orderMoves(&moves);
        var best = Scored{};
        var first = true;
        for (moves.items[0..moves.len]) |move| {
            const captured = self.doMove(move);
            var child: Scored = undefined;
            var score: i32 = 0;
            if (first) {
                child = try self.alphaBeta(depth - 1, -beta, -alpha, ply + 1);
                score = -child.score;
            } else {
                child = try self.alphaBeta(depth - 1, -alpha - 1, -alpha, ply + 1);
                score = -child.score;
                if (score > alpha and score < beta) {
                    child = try self.alphaBeta(depth - 1, -beta, -alpha, ply + 1);
                    score = -child.score;
                }
            }
            self.undoMove(move, captured);
            if (score > best.score) {
                best.score = score;
                best.has_best = true;
                best.pv.len = 0;
                pvAppend(&best.pv, move);
                for (child.pv.items[0..child.pv.len]) |pv_move| pvAppend(&best.pv, pv_move);
            }
            if (score > alpha) alpha = score;
            if (alpha >= beta) break;
            first = false;
        }
        return best;
    }

    fn run(self: *SearchContext) SearchResult {
        var result = SearchResult{};
        var best = Scored{};
        var completed_depth: u32 = 0;
        var stopped = false;
        const max_depth = @min(self.limits.depth, core.max_pv);
        var depth: u32 = 1;
        iterations: while (depth <= max_depth) : (depth += 1) {
            const current = self.alphaBeta(@intCast(depth), -core.infinity, core.infinity, 0) catch {
                stopped = true;
                break :iterations;
            };
            best = current;
            completed_depth = depth;
            const magnitude = if (best.score < 0) -best.score else best.score;
            if (magnitude >= core.mate_value - 100) break;
        }
        result.has_best_move = best.has_best;
        if (best.has_best and best.pv.len > 0) result.best_move = best.pv.items[0];
        result.pv = best.pv;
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
    return context.run();
}

test "search returns a legal principal variation" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const result = searchEngine(&engine, .{ .depth = 2, .nodes = 100000 });
    try std.testing.expect(result.has_best_move);
    try std.testing.expect(result.pv.len > 0);
    var replay = core.Engine{};
    try std.testing.expect(replay.resetFen(core.initial_fen));
    for (result.pv.items[0..result.pv.len]) |move| {
        try std.testing.expect(replay.applyMove(move).ok);
    }
}

test "search preserves repetition history" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    for ([_][]const u8{ "b7b8", "a0a1", "b8b7", "a1a0" }) |text| {
        try std.testing.expect(engine.applyMove(core.moveFromStr(text).?).ok);
    }
    const result = searchEngine(&engine, .{ .depth = 3, .nodes = 0 });
    try std.testing.expectEqual(@as(i32, -2), result.score);
}
