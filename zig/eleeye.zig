const std = @import("std");

pub const rows = 10;
pub const cols = 9;
pub const max_moves = 256;
pub const max_history = 1024;
pub const max_pv = 64;
pub const initial_fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
pub const mate_value = 10000;
pub const infinity = 1000000;

pub const Side = enum(u1) { red = 0, black = 1 };
pub const PieceType = enum(u3) { general, advisor, elephant, horse, rook, cannon, pawn };
pub const EndKind = enum(u3) { none, checkmate, stalemate, repetition, resign, agreement };

pub const Piece = struct {
    side: Side,
    kind: PieceType,
};

pub const Board = [rows][cols]?Piece;

pub const Position = struct {
    row: i32 = 0,
    col: i32 = 0,
};

pub const Move = struct {
    from: Position = .{},
    to: Position = .{},
};

pub const MoveList = struct {
    items: [max_moves]Move = undefined,
    len: usize = 0,
    overflow: bool = false,

    pub fn append(self: *MoveList, move: Move) void {
        if (self.len >= max_moves) {
            self.overflow = true;
            return;
        }
        self.items[self.len] = move;
        self.len += 1;
    }
};

pub const ParsedFen = struct {
    board: Board,
    side: Side,
};

pub const HistoryEntry = struct {
    key: u64 = 0,
    count: u32 = 0,
};

pub const History = struct {
    entries: [max_history]HistoryEntry = undefined,
    len: usize = 0,

    pub fn add(self: *History, key: u64) void {
        for (self.entries[0..self.len]) |*entry| {
            if (entry.key == key) {
                entry.count += 1;
                return;
            }
        }
        if (self.len >= max_history) return;
        self.entries[self.len] = .{ .key = key, .count = 1 };
        self.len += 1;
    }

    pub fn remove(self: *History, key: u64) void {
        for (self.entries[0..self.len]) |*entry| {
            if (entry.key != key) continue;
            if (entry.count > 0) entry.count -= 1;
            if (entry.count == 0) {
                self.len -= 1;
                entry.* = self.entries[self.len];
            }
            return;
        }
    }

    pub fn count(self: *const History, key: u64) u32 {
        for (self.entries[0..self.len]) |entry| {
            if (entry.key == key) return entry.count;
        }
        return 0;
    }
};

pub fn emptyBoard() Board {
    var board: Board = undefined;
    for (&board) |*row| {
        for (row) |*cell| cell.* = null;
    }
    return board;
}

pub fn opposite(side: Side) Side {
    return if (side == .red) .black else .red;
}

fn inside(row: i32, col: i32) bool {
    return row >= 0 and row < rows and col >= 0 and col < cols;
}

fn lower(value: u8) u8 {
    return if (value >= 'A' and value <= 'Z') value + ('a' - 'A') else value;
}

fn isSpace(value: u8) bool {
    return value == ' ' or value == '\t' or value == '\r' or value == '\n';
}

fn nextField(text: []const u8, index: *usize) ?[]const u8 {
    while (index.* < text.len and isSpace(text[index.*])) index.* += 1;
    if (index.* >= text.len) return null;
    const start = index.*;
    while (index.* < text.len and !isSpace(text[index.*])) index.* += 1;
    return text[start..index.*];
}

fn allDigits(text: []const u8) bool {
    if (text.len == 0) return false;
    for (text) |value| if (value < '0' or value > '9') return false;
    return true;
}

pub fn pieceChar(piece: Piece) u8 {
    var value: u8 = switch (piece.kind) {
        .general => 'K',
        .advisor => 'A',
        .elephant => 'B',
        .horse => 'N',
        .rook => 'R',
        .cannon => 'C',
        .pawn => 'P',
    };
    if (piece.side == .black) value = value - 'A' + 'a';
    return value;
}

pub fn pieceFromChar(value: u8) ?Piece {
    const red = value >= 'A' and value <= 'Z';
    const black = value >= 'a' and value <= 'z';
    if (!red and !black) return null;
    const upper = if (red) value else value - 'a' + 'A';
    const kind: PieceType = switch (upper) {
        'K' => .general,
        'A' => .advisor,
        'B' => .elephant,
        'N' => .horse,
        'R' => .rook,
        'C' => .cannon,
        'P' => .pawn,
        else => return null,
    };
    return .{ .side = if (red) .red else .black, .kind = kind };
}

pub fn sideFromChar(value: u8) ?Side {
    return switch (lower(value)) {
        'w', 'r' => .red,
        'b' => .black,
        else => null,
    };
}

pub fn sideChar(side: Side) u8 {
    return if (side == .red) 'w' else 'b';
}

pub fn parseFen(text: []const u8) ?ParsedFen {
    var fields: [6][]const u8 = undefined;
    var field_count: usize = 0;
    var field_index: usize = 0;
    while (nextField(text, &field_index)) |field| {
        if (field_count >= fields.len) return null;
        fields[field_count] = field;
        field_count += 1;
    }
    if (field_count != 6) return null;
    if (!std.mem.eql(u8, fields[2], "-") or !std.mem.eql(u8, fields[3], "-")) return null;
    if (!allDigits(fields[4]) or !allDigits(fields[5]) or fields[5][0] == '0') return null;
    if (fields[1].len != 1) return null;
    const side = sideFromChar(fields[1][0]) orelse return null;

    var board = emptyBoard();
    var red_kings: usize = 0;
    var black_kings: usize = 0;
    var row: usize = 0;
    var col: usize = 0;
    var index: usize = 0;
    const position = fields[0];
    while (index < position.len) {
        const value = position[index];
        index += 1;
        if (value == '/') {
            if (col != cols or row + 1 >= rows) return null;
            row += 1;
            col = 0;
            continue;
        }
        if (value >= '1' and value <= '9') {
            col += value - '0';
            if (col > cols) return null;
            continue;
        }
        if (col >= cols) return null;
        const piece = pieceFromChar(value) orelse return null;
        board[row][col] = piece;
        if (piece.kind == .general) {
            if (piece.side == .red) red_kings += 1 else black_kings += 1;
        }
        col += 1;
    }
    if (row != rows - 1 or col != cols or red_kings != 1 or black_kings != 1) return null;
    return .{ .board = board, .side = side };
}

fn appendByte(out: []u8, index: *usize, value: u8) !void {
    if (index.* >= out.len) return error.NoSpace;
    out[index.*] = value;
    index.* += 1;
}

fn appendText(out: []u8, index: *usize, text: []const u8) !void {
    for (text) |value| try appendByte(out, index, value);
}

pub fn boardToFen(board: *const Board, side: Side, out: []u8) ![]u8 {
    var index: usize = 0;
    for (0..rows) |row| {
        var empty: usize = 0;
        for (0..cols) |col| {
            if (board[row][col]) |piece| {
                if (empty != 0) {
                    try appendByte(out, &index, @intCast('0' + empty));
                    empty = 0;
                }
                try appendByte(out, &index, pieceChar(piece));
            } else {
                empty += 1;
            }
        }
        if (empty != 0) try appendByte(out, &index, @intCast('0' + empty));
        if (row + 1 < rows) try appendByte(out, &index, '/');
    }
    try appendByte(out, &index, ' ');
    try appendByte(out, &index, sideChar(side));
    try appendText(out, &index, " - - 0 1");
    return out[0..index];
}

pub fn positionHash(board: *const Board, side: Side) u64 {
    var hash: u64 = 1469598103934665603;
    for (0..rows) |row| {
        for (0..cols) |col| {
            const value = if (board[row][col]) |piece| pieceChar(piece) else @as(u8, '0');
            hash = (hash ^ value) *% 1099511628211;
        }
    }
    hash = (hash ^ sideChar(side)) *% 1099511628211;
    return hash;
}

pub fn validBoard(board: *const Board) bool {
    var red_kings: usize = 0;
    var black_kings: usize = 0;
    for (0..rows) |row| {
        for (0..cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.kind == .general) {
                    if (piece.side == .red) red_kings += 1 else black_kings += 1;
                }
            }
        }
    }
    return red_kings == 1 and black_kings == 1;
}

fn addPseudo(list: *MoveList, board: *const Board, side: Side, from: Position, row: i32, col: i32) void {
    if (!inside(row, col)) return;
    const target = board[@intCast(row)][@intCast(col)];
    if (target == null or target.?.side != side) list.append(.{ .from = from, .to = .{ .row = row, .col = col } });
}

pub fn pseudoMovesFrom(board: *const Board, from: Position) MoveList {
    var result = MoveList{};
    if (!inside(from.row, from.col)) return result;
    const fr: usize = @intCast(from.row);
    const fc: usize = @intCast(from.col);
    const piece = board[fr][fc] orelse return result;
    const side = piece.side;

    switch (piece.kind) {
        .general, .advisor => {
            const diagonal = piece.kind == .advisor;
            const directions = if (diagonal)
                [_][2]i32{ .{ 1, 1 }, .{ 1, -1 }, .{ -1, 1 }, .{ -1, -1 } }
            else
                [_][2]i32{ .{ 1, 0 }, .{ -1, 0 }, .{ 0, 1 }, .{ 0, -1 } };
            for (directions) |direction| {
                const row = from.row + direction[0];
                const col = from.col + direction[1];
                if (col < 3 or col > 5) continue;
                if (side == .red and (row < 7 or row > 9)) continue;
                if (side == .black and (row < 0 or row > 2)) continue;
                addPseudo(&result, board, side, from, row, col);
            }
        },
        .elephant => {
            const directions = [_][2]i32{ .{ 2, 2 }, .{ 2, -2 }, .{ -2, 2 }, .{ -2, -2 } };
            for (directions) |direction| {
                const row = from.row + direction[0];
                const col = from.col + direction[1];
                if (!inside(row, col)) continue;
                if (side == .red and row < 5) continue;
                if (side == .black and row > 4) continue;
                if (board[@intCast(from.row + @divTrunc(direction[0], 2))][@intCast(from.col + @divTrunc(direction[1], 2))] != null) continue;
                addPseudo(&result, board, side, from, row, col);
            }
        },
        .horse => {
            const directions = [_][4]i32{
                .{ -2, -1, -1, 0 }, .{ -2, 1, -1, 0 }, .{ 2, -1, 1, 0 }, .{ 2, 1, 1, 0 },
                .{ -1, -2, 0, -1 }, .{ 1, -2, 0, -1 }, .{ -1, 2, 0, 1 }, .{ 1, 2, 0, 1 },
            };
            for (directions) |direction| {
                const row = from.row + direction[0];
                const col = from.col + direction[1];
                if (!inside(row, col)) continue;
                if (board[@intCast(from.row + direction[2])][@intCast(from.col + direction[3])] != null) continue;
                addPseudo(&result, board, side, from, row, col);
            }
        },
        .rook => {
            const directions = [_][2]i32{ .{ 1, 0 }, .{ -1, 0 }, .{ 0, 1 }, .{ 0, -1 } };
            for (directions) |direction| {
                var row = from.row + direction[0];
                var col = from.col + direction[1];
                while (inside(row, col)) {
                    const target = board[@intCast(row)][@intCast(col)];
                    if (target != null) {
                        addPseudo(&result, board, side, from, row, col);
                        break;
                    }
                    result.append(.{ .from = from, .to = .{ .row = row, .col = col } });
                    row += direction[0];
                    col += direction[1];
                }
            }
        },
        .cannon => {
            const directions = [_][2]i32{ .{ 1, 0 }, .{ -1, 0 }, .{ 0, 1 }, .{ 0, -1 } };
            for (directions) |direction| {
                var row = from.row + direction[0];
                var col = from.col + direction[1];
                var screen = false;
                while (inside(row, col)) {
                    const target = board[@intCast(row)][@intCast(col)];
                    if (!screen) {
                        if (target != null) screen = true else result.append(.{ .from = from, .to = .{ .row = row, .col = col } });
                    } else if (target != null) {
                        if (target.?.side != side) result.append(.{ .from = from, .to = .{ .row = row, .col = col } });
                        break;
                    }
                    row += direction[0];
                    col += direction[1];
                }
            }
        },
        .pawn => {
            const forward: i32 = if (side == .red) -1 else 1;
            addPseudo(&result, board, side, from, from.row + forward, from.col);
            const crossed = if (side == .red) from.row <= 4 else from.row >= 5;
            if (crossed) {
                addPseudo(&result, board, side, from, from.row, from.col - 1);
                addPseudo(&result, board, side, from, from.row, from.col + 1);
            }
        },
    }
    return result;
}

pub fn findKing(board: *const Board, side: Side) ?Position {
    for (0..rows) |row| {
        for (0..cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.side == side and piece.kind == .general) return .{ .row = @intCast(row), .col = @intCast(col) };
            }
        }
    }
    return null;
}

fn attacksSquare(board: *const Board, from: Position, target: Position) bool {
    if (!inside(from.row, from.col) or !inside(target.row, target.col) or
        (from.row == target.row and from.col == target.col)) return false;
    const fr: usize = @intCast(from.row);
    const fc: usize = @intCast(from.col);
    const tr: usize = @intCast(target.row);
    const tc: usize = @intCast(target.col);
    const piece = board[fr][fc] orelse return false;
    if (board[tr][tc]) |destination| {
        if (destination.side == piece.side) return false;
    }
    const dr = target.row - from.row;
    const dc = target.col - from.col;
    const adr = if (dr < 0) -dr else dr;
    const adc = if (dc < 0) -dc else dc;
    switch (piece.kind) {
        .general => {
            if (target.col < 3 or target.col > 5 or adr + adc != 1) return false;
            return if (piece.side == .red)
                target.row >= 7 and target.row <= 9
            else
                target.row >= 0 and target.row <= 2;
        },
        .advisor => {
            if (target.col < 3 or target.col > 5 or adr != 1 or adc != 1) return false;
            return if (piece.side == .red)
                target.row >= 7 and target.row <= 9
            else
                target.row >= 0 and target.row <= 2;
        },
        .elephant => {
            if (adr != 2 or adc != 2) return false;
            if (piece.side == .red and target.row < 5) return false;
            if (piece.side == .black and target.row > 4) return false;
            return board[@intCast(from.row + @divTrunc(dr, 2))][@intCast(from.col + @divTrunc(dc, 2))] == null;
        },
        .horse => {
            if (!((adr == 2 and adc == 1) or (adr == 1 and adc == 2))) return false;
            const leg_row = from.row + (if (adr == 2) @divTrunc(dr, 2) else 0);
            const leg_col = from.col + (if (adc == 2) @divTrunc(dc, 2) else 0);
            return board[@intCast(leg_row)][@intCast(leg_col)] == null;
        },
        .rook => {
            if (dr != 0 and dc != 0) return false;
            const row_step: i32 = if (dr == 0) 0 else if (dr > 0) 1 else -1;
            const col_step: i32 = if (dc == 0) 0 else if (dc > 0) 1 else -1;
            var row = from.row + row_step;
            var col = from.col + col_step;
            while (row != target.row or col != target.col) {
                if (board[@intCast(row)][@intCast(col)] != null) return false;
                row += row_step;
                col += col_step;
            }
            return true;
        },
        .cannon => {
            if (dr != 0 and dc != 0) return false;
            const row_step: i32 = if (dr == 0) 0 else if (dr > 0) 1 else -1;
            const col_step: i32 = if (dc == 0) 0 else if (dc > 0) 1 else -1;
            var row = from.row + row_step;
            var col = from.col + col_step;
            var screens: usize = 0;
            while (row != target.row or col != target.col) {
                if (board[@intCast(row)][@intCast(col)] != null) screens += 1;
                row += row_step;
                col += col_step;
            }
            return screens == 1;
        },
        .pawn => {
            const forward: i32 = if (piece.side == .red) -1 else 1;
            if (dr == forward and dc == 0) return true;
            const crossed = if (piece.side == .red) from.row <= 4 else from.row >= 5;
            return crossed and dr == 0 and (dc == 1 or dc == -1);
        },
    }
}

pub fn attacked(board: *const Board, row: i32, col: i32, by_side: Side) bool {
    for (0..rows) |r| {
        for (0..cols) |c| {
            if (board[r][c]) |piece| {
                if (piece.side == by_side and attacksSquare(board, .{ .row = @intCast(r), .col = @intCast(c) }, .{ .row = row, .col = col })) return true;
            }
        }
    }
    const king = findKing(board, by_side) orelse return false;
    if (king.col != col) return false;
    const low = @min(king.row, row);
    const high = @max(king.row, row);
    var blocked = false;
    var r = low + 1;
    while (r < high) : (r += 1) {
        if (board[@intCast(r)][@intCast(col)] != null) {
            blocked = true;
            break;
        }
    }
    return !blocked;
}

pub fn inCheck(board: *const Board, side: Side) bool {
    const king = findKing(board, side) orelse return false;
    return attacked(board, king.row, king.col, opposite(side));
}

fn isLegalMove(board: *const Board, move: Move) bool {
    if (!inside(move.from.row, move.from.col) or !inside(move.to.row, move.to.col)) return false;
    const fr: usize = @intCast(move.from.row);
    const fc: usize = @intCast(move.from.col);
    const tr: usize = @intCast(move.to.row);
    const tc: usize = @intCast(move.to.col);
    const piece = board[fr][fc] orelse return false;
    var copy = board.*;
    copy[tr][tc] = piece;
    copy[fr][fc] = null;
    return !inCheck(&copy, piece.side);
}

pub fn legalMovesFrom(board: *const Board, from: Position) MoveList {
    var result = MoveList{};
    if (!inside(from.row, from.col)) return result;
    const pseudo = pseudoMovesFrom(board, from);
    for (pseudo.items[0..pseudo.len]) |move| {
        if (isLegalMove(board, move)) result.append(move);
    }
    return result;
}

pub fn legalMovesAll(board: *const Board, side: Side) MoveList {
    var result = MoveList{};
    for (0..rows) |row| {
        for (0..cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.side != side) continue;
                const moves = legalMovesFrom(board, .{ .row = @intCast(row), .col = @intCast(col) });
                for (moves.items[0..moves.len]) |move| result.append(move);
            }
        }
    }
    return result;
}

pub fn hasAnyLegalMove(board: *const Board, side: Side) bool {
    for (0..rows) |row| {
        for (0..cols) |col| {
            if (board[row][col]) |piece| {
                if (piece.side != side) continue;
                const moves = legalMovesFrom(board, .{ .row = @intCast(row), .col = @intCast(col) });
                if (moves.len != 0) return true;
            }
        }
    }
    return false;
}

pub const MoveResult = struct {
    ok: bool = false,
    reason: []const u8 = "",
    captured: ?Piece = null,
    mover: Side = .red,
    check: bool = false,
    end_kind: EndKind = .none,
};

pub const Engine = struct {
    board: Board = emptyBoard(),
    start_board: Board = emptyBoard(),
    turn: Side = .red,
    side0: Side = .red,
    moves: [max_history]Move = undefined,
    move_keys: [max_history]u64 = undefined,
    move_len: usize = 0,
    history: History = .{},
    last_move: ?Move = null,
    game_over: bool = false,
    end_kind: EndKind = .none,
    winner: ?Side = null,

    pub fn resetFen(self: *Engine, fen: []const u8) bool {
        const parsed = parseFen(fen) orelse return false;
        self.* = .{};
        self.board = parsed.board;
        self.start_board = parsed.board;
        self.turn = parsed.side;
        self.side0 = parsed.side;
        self.history.add(positionHash(&self.board, self.turn));
        return true;
    }

    pub fn setPosition(self: *Engine, board: Board, side: Side) bool {
        if (!validBoard(&board)) return false;
        self.* = .{};
        self.board = board;
        self.start_board = board;
        self.turn = side;
        self.side0 = side;
        self.history.add(positionHash(&self.board, self.turn));
        return true;
    }

    pub fn legalMoves(self: *const Engine) MoveList {
        return legalMovesAll(&self.board, self.turn);
    }

    pub fn legalTargets(self: *const Engine, from: Position) MoveList {
        return legalMovesFrom(&self.board, from);
    }

    pub fn applyMove(self: *Engine, move: Move) MoveResult {
        var result = MoveResult{ .mover = self.turn };
        if (self.game_over) {
            result.reason = "over";
            return result;
        }
        if (!inside(move.from.row, move.from.col) or !inside(move.to.row, move.to.col)) {
            result.reason = "badmove";
            return result;
        }
        const fr: usize = @intCast(move.from.row);
        const fc: usize = @intCast(move.from.col);
        const tr: usize = @intCast(move.to.row);
        const tc: usize = @intCast(move.to.col);
        const piece = self.board[fr][fc] orelse {
            result.reason = "nopiece";
            return result;
        };
        if (piece.side != self.turn) {
            result.reason = "wrongturn";
            return result;
        }
        const legal = legalMovesFrom(&self.board, move.from);
        var found = false;
        for (legal.items[0..legal.len]) |candidate| {
            if (candidate.to.row == move.to.row and candidate.to.col == move.to.col) found = true;
        }
        if (!found) {
            result.reason = "illegal";
            return result;
        }
        result.captured = self.board[tr][tc];
        self.board[tr][tc] = piece;
        self.board[fr][fc] = null;
        self.last_move = move;
        self.turn = opposite(self.turn);
        if (self.move_len < max_history) {
            self.moves[self.move_len] = move;
            self.move_keys[self.move_len] = positionHash(&self.board, self.turn);
            self.move_len += 1;
        }
        self.history.add(positionHash(&self.board, self.turn));
        if (!hasAnyLegalMove(&self.board, self.turn)) {
            self.game_over = true;
            self.end_kind = if (inCheck(&self.board, self.turn)) .checkmate else .stalemate;
            self.winner = opposite(self.turn);
        } else if (self.history.count(positionHash(&self.board, self.turn)) >= 3) {
            self.game_over = true;
            self.end_kind = .repetition;
            self.winner = null;
        }
        result.ok = true;
        result.check = !self.game_over and inCheck(&self.board, self.turn);
        result.end_kind = if (self.game_over) self.end_kind else .none;
        return result;
    }

    pub fn undo(self: *Engine) bool {
        if (self.move_len == 0) return false;
        self.history.remove(self.move_keys[self.move_len - 1]);
        self.move_len -= 1;
        self.board = self.start_board;
        for (self.moves[0..self.move_len]) |move| {
            const fr: usize = @intCast(move.from.row);
            const fc: usize = @intCast(move.from.col);
            const tr: usize = @intCast(move.to.row);
            const tc: usize = @intCast(move.to.col);
            self.board[tr][tc] = self.board[fr][fc];
            self.board[fr][fc] = null;
        }
        self.turn = if (self.move_len % 2 == 0) self.side0 else opposite(self.side0);
        self.last_move = if (self.move_len == 0) null else self.moves[self.move_len - 1];
        self.game_over = false;
        self.end_kind = .none;
        self.winner = null;
        return true;
    }

    pub fn resign(self: *Engine, side: Side) bool {
        if (self.game_over) return false;
        self.game_over = true;
        self.end_kind = .resign;
        self.winner = opposite(side);
        return true;
    }

    pub fn agreeDraw(self: *Engine) bool {
        if (self.game_over) return false;
        self.game_over = true;
        self.end_kind = .agreement;
        self.winner = null;
        return true;
    }
};

pub fn moveFromStr(text: []const u8) ?Move {
    if (text.len != 4) return null;
    if (text[0] < 'a' or text[0] > 'i' or text[2] < 'a' or text[2] > 'i') return null;
    if (text[1] < '0' or text[1] > '9' or text[3] < '0' or text[3] > '9') return null;
    return .{
        .from = .{ .row = text[1] - '0', .col = text[0] - 'a' },
        .to = .{ .row = text[3] - '0', .col = text[2] - 'a' },
    };
}

pub fn moveToStr(move: Move, out: []u8) ![]u8 {
    if (out.len < 4 or !inside(move.from.row, move.from.col) or !inside(move.to.row, move.to.col)) return error.NoSpace;
    out[0] = @intCast('a' + move.from.col);
    out[1] = @intCast('0' + move.from.row);
    out[2] = @intCast('a' + move.to.col);
    out[3] = @intCast('0' + move.to.row);
    return out[0..4];
}

test "initial position and FEN round trip" {
    var engine = Engine{};
    try std.testing.expect(engine.resetFen(initial_fen));
    try std.testing.expectEqual(@as(usize, 44), engine.legalMoves().len);
    var buffer: [128]u8 = undefined;
    const fen = try boardToFen(&engine.board, engine.turn, &buffer);
    try std.testing.expectEqualStrings(initial_fen, fen);
}

test "move and undo restore position" {
    var engine = Engine{};
    try std.testing.expect(engine.resetFen(initial_fen));
    var before_buffer: [128]u8 = undefined;
    const before = try boardToFen(&engine.board, engine.turn, &before_buffer);
    const move = moveFromStr("h7e7").?;
    try std.testing.expect(engine.applyMove(move).ok);
    try std.testing.expect(engine.undo());
    try std.testing.expectEqual(@as(usize, 0), engine.move_len);
    var after_buffer: [128]u8 = undefined;
    const after = try boardToFen(&engine.board, engine.turn, &after_buffer);
    try std.testing.expectEqualStrings(before, after);
    try std.testing.expectEqual(@as(usize, 44), engine.legalMoves().len);
}

test "repetition and undo" {
    var board = emptyBoard();
    board[9][4] = pieceFromChar('K');
    board[0][3] = pieceFromChar('k');
    board[5][0] = pieceFromChar('R');
    var engine = Engine{};
    try std.testing.expect(engine.setPosition(board, .red));
    const cycle = [_][4]i32{
        .{ 5, 0, 6, 0 }, .{ 0, 3, 1, 3 }, .{ 6, 0, 5, 0 }, .{ 1, 3, 0, 3 },
    };
    for (0..8) |index| {
        const step = cycle[index % 4];
        const move = Move{ .from = .{ .row = step[0], .col = step[1] }, .to = .{ .row = step[2], .col = step[3] } };
        try std.testing.expect(engine.applyMove(move).ok);
    }
    try std.testing.expect(engine.game_over);
    try std.testing.expectEqual(EndKind.repetition, engine.end_kind);
    const key = positionHash(&engine.board, engine.turn);
    try std.testing.expectEqual(@as(u32, 3), engine.history.count(key));
    try std.testing.expect(engine.undo());
    try std.testing.expect(!engine.game_over);
    try std.testing.expectEqual(@as(u32, 2), engine.history.count(key));
}

test "invalid FEN is rejected" {
    try std.testing.expect(parseFen("") == null);
    try std.testing.expect(parseFen("9/9/9/9/9/9/9/9/9/9 w - - 0 1") == null);
}
