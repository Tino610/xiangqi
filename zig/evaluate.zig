const std = @import("std");
const core = @import("eleeye.zig");
const tables = @import("eval_tables.zig");

const total_midgame: i32 = 66;
const total_attack: i32 = 8;

fn squareIndex(row: usize, col: usize, side: core.Side) usize {
    const square = (col + 3) + ((row + 3) << 4);
    return if (side == .red) square else 254 - square;
}

fn interpolate(mid: u8, end: u8, phase: i32) i32 {
    return @divTrunc(@as(i32, mid) * phase + @as(i32, end) * (total_midgame - phase), total_midgame);
}

pub fn phaseValue(board: *const core.Board) i32 {
    var raw: i32 = 0;
    for (0..core.rows) |row| {
        for (0..core.cols) |col| {
            if (board[row][col]) |piece| {
                raw += switch (piece.kind) {
                    .general => 0,
                    .rook => 6,
                    .horse, .cannon => 3,
                    else => 1,
                };
            }
        }
    }
    return @divTrunc((2 * total_midgame - raw) * raw, total_midgame);
}

fn attacksInOpponentHalf(side: core.Side, row: usize) bool {
    return if (side == .red) row < 5 else row >= 5;
}

fn attackPressure(board: *const core.Board, side: core.Side) i32 {
    const other = core.opposite(side);
    var attacks: i32 = 0;
    var own_simple: i32 = 0;
    var other_simple: i32 = 0;
    for (0..core.rows) |row| {
        for (0..core.cols) |col| {
            if (board[row][col]) |piece| {
                const simple: i32 = switch (piece.kind) {
                    .rook => 2,
                    .horse, .cannon => 1,
                    else => 0,
                };
                if (piece.side == side) {
                    own_simple += simple;
                    if (attacksInOpponentHalf(side, row)) {
                        attacks += switch (piece.kind) {
                            .horse, .rook => 2,
                            .cannon, .pawn => 1,
                            else => 0,
                        };
                    }
                } else if (piece.side == other) {
                    other_simple += simple;
                }
            }
        }
    }
    if (own_simple > other_simple) attacks += (own_simple - other_simple) * 2;
    return @min(attacks, total_attack);
}

fn tableValue(piece: core.Piece, row: usize, col: usize, phase: i32, red_pressure: i32, black_pressure: i32) i32 {
    const square = squareIndex(row, col, piece.side);
    const pressure = if (piece.side == .red) black_pressure else red_pressure;
    return switch (piece.kind) {
        .general => interpolate(tables.king_pawn_mid_attacking[square], tables.king_pawn_end_attacking[square], phase),
        .advisor, .elephant => {
            const threatened: i32 = tables.advisor_bishop_threatened[square];
            const threatless: i32 = tables.advisor_bishop_threatless[square];
            return @divTrunc(threatened * pressure + threatless * (total_attack - pressure), total_attack);
        },
        .horse => interpolate(tables.knight_midgame[square], tables.knight_endgame[square], phase),
        .rook => interpolate(tables.rook_midgame[square], tables.rook_endgame[square], phase),
        .cannon => interpolate(tables.cannon_midgame[square], tables.cannon_endgame[square], phase),
        .pawn => {
            const attacking = interpolate(tables.king_pawn_mid_attacking[square], tables.king_pawn_end_attacking[square], phase);
            const attackless = interpolate(tables.king_pawn_mid_attackless[square], tables.king_pawn_end_attackless[square], phase);
            return @divTrunc(attacking * pressure + attackless * (total_attack - pressure), total_attack);
        },
    };
}

fn rookMobility(board: *const core.Board, side: core.Side) i32 {
    const directions = [_][2]i32{ .{ 1, 0 }, .{ -1, 0 }, .{ 0, 1 }, .{ 0, -1 } };
    var total: i32 = 0;
    for (0..core.rows) |row| {
        for (0..core.cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.side != side or piece.kind != .rook) continue;
                for (directions) |direction| {
                    var r: i32 = @as(i32, @intCast(row)) + direction[0];
                    var c: i32 = @as(i32, @intCast(col)) + direction[1];
                    while (r >= 0 and r < core.rows and c >= 0 and c < core.cols) {
                        if (board[@intCast(r)][@intCast(c)] != null) break;
                        total += 1;
                        r += direction[0];
                        c += direction[1];
                    }
                }
            }
        }
    }
    return total;
}

fn isEdge(row: i32, col: i32) bool {
    return row == 0 or row == core.rows - 1 or col == 0 or col == core.cols - 1;
}

fn knightTrapPenalty(board: *const core.Board, side: core.Side) i32 {
    var penalty: i32 = 0;
    const other = core.opposite(side);
    for (0..core.rows) |row| {
        for (0..core.cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.side != side or piece.kind != .horse) continue;
                const pseudo = core.pseudoMovesFrom(board, .{ .row = @intCast(row), .col = @intCast(col) });
                var safe: i32 = 0;
                for (pseudo.items[0..pseudo.len]) |move| {
                    if (isEdge(move.to.row, move.to.col)) continue;
                    if (board[@intCast(move.to.row)][@intCast(move.to.col)] != null) continue;
                    if (!core.attacked(board, move.to.row, move.to.col, other)) safe += 1;
                }
                if (safe == 0) penalty += 10 else if (safe == 1) penalty += 5;
            }
        }
    }
    return penalty;
}

pub fn evaluate(board: *const core.Board, side: core.Side) i32 {
    const phase = phaseValue(board);
    const red_pressure = attackPressure(board, .red);
    const black_pressure = attackPressure(board, .black);
    var red_score: i32 = @divTrunc(80 * (total_attack - black_pressure), total_attack);
    var black_score: i32 = @divTrunc(80 * (total_attack - red_pressure), total_attack);
    for (0..core.rows) |row| {
        for (0..core.cols) |col| {
            if (board[row][col]) |piece| {
                const value = tableValue(piece, row, col, phase, red_pressure, black_pressure);
                if (piece.side == .red) red_score += value else black_score += value;
            }
        }
    }
    var score = if (side == .red) red_score - black_score else black_score - red_score;
    score += @divTrunc(4 * phase + 2, total_midgame);
    const mobility = rookMobility(board, .red) - rookMobility(board, .black);
    score += if (side == .red) @divTrunc(mobility, 2) else -@divTrunc(mobility, 2);
    const traps = knightTrapPenalty(board, .black) - knightTrapPenalty(board, .red);
    score += if (side == .red) traps else -traps;
    if (core.inCheck(board, side)) score -= 20;
    if (core.inCheck(board, core.opposite(side))) score += 20;
    score += 5;
    return score;
}

test "evaluation is finite and symmetric" {
    var engine = core.Engine{};
    try std.testing.expect(engine.resetFen(core.initial_fen));
    const red = evaluate(&engine.board, .red);
    const black = evaluate(&engine.board, .black);
    const phase = phaseValue(&engine.board);
    const tempo = @divTrunc(4 * phase + 2, total_midgame) + 5;
    try std.testing.expectEqual(red + black, 2 * tempo);
    try std.testing.expect(@abs(red) < core.mate_value);
}
