const std = @import("std");
const builtin = @import("builtin");
const core = @import("eleeye.zig");
const evaluation = @import("evaluate.zig");
const search = @import("search_enhanced.zig");

// A small arena keeps the browser ABI independent of WASI and libc.
var heap: [262144]u8 = undefined;
var heap_offset: usize = 0;

fn heapBase() usize {
    return @intFromPtr(&heap);
}

export fn eleeye_version() i32 {
    return 1;
}

export fn eleeye_reset_allocator() void {
    heap_offset = 0;
}

export fn eleeye_alloc(size: usize) usize {
    if (size > heap.len) return 0;
    const aligned = (size + 7) & ~@as(usize, 7);
    if (aligned > heap.len - heap_offset) return 0;
    const address = heapBase() + heap_offset;
    heap_offset += aligned;
    return address;
}

export fn eleeye_evaluate(fen_ptr: [*]const u8, fen_len: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return core.infinity;
    return evaluation.evaluate(&engine.board, engine.turn);
}

export fn eleeye_legal_moves(fen_ptr: [*]const u8, fen_len: usize, out_ptr: [*]u8, out_cap: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return -1;
    const moves = engine.legalMoves();
    const required = moves.len * 4;
    if (out_cap < required) return -2;
    for (moves.items[0..moves.len], 0..) |move, index| {
        const offset = index * 4;
        out_ptr[offset] = @intCast('a' + move.from.col);
        out_ptr[offset + 1] = @intCast('0' + move.from.row);
        out_ptr[offset + 2] = @intCast('a' + move.to.col);
        out_ptr[offset + 3] = @intCast('0' + move.to.row);
    }
    return @intCast(moves.len);
}

fn writeU32(out_ptr: [*]u8, offset: usize, value: u32) void {
    out_ptr[offset] = @truncate(value);
    out_ptr[offset + 1] = @truncate(value >> 8);
    out_ptr[offset + 2] = @truncate(value >> 16);
    out_ptr[offset + 3] = @truncate(value >> 24);
}

fn writeI32(out_ptr: [*]u8, offset: usize, value: i32) void {
    writeU32(out_ptr, offset, @bitCast(value));
}

fn writeU16(out_ptr: [*]u8, offset: usize, value: u16) void {
    out_ptr[offset] = @truncate(value);
    out_ptr[offset + 1] = @truncate(value >> 8);
}

fn writeMove(out_ptr: [*]u8, offset: usize, move: core.Move) void {
    out_ptr[offset] = @intCast('a' + move.from.col);
    out_ptr[offset + 1] = @intCast('0' + move.from.row);
    out_ptr[offset + 2] = @intCast('a' + move.to.col);
    out_ptr[offset + 3] = @intCast('0' + move.to.row);
}

const detailed_header_size = 24;
const detailed_trace_size = 20;
const detailed_format_version = 1;

// Detailed WASM builds import this callback for live iterative-deepening updates.
// Native tests and legacy JavaScript callers may provide a no-op implementation.
extern fn xq_search_progress(depth: u32, score: i32, nodes: u32, has_best: u8, from_row: u8, from_col: u8, to_row: u8, to_col: u8) void;

fn detailedProgress(depth: u32, score: i32, nodes: u32, has_best: bool, move: core.Move) void {
    if (comptime builtin.target.os.tag == .freestanding) {
        xq_search_progress(depth, score, nodes, @intFromBool(has_best), @intCast(move.from.row), @intCast(move.from.col), @intCast(move.to.row), @intCast(move.to.col));
    }
}

fn searchAndWrite(engine: *core.Engine, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const result = search.searchEngine(engine, .{ .depth = depth, .nodes = nodes });
    const required = 16 + result.pv.len * 4;
    if (out_cap < required) return -2;
    writeI32(out_ptr, 0, result.score);
    writeU32(out_ptr, 4, result.depth);
    writeU32(out_ptr, 8, result.nodes);
    out_ptr[12] = @intFromBool(result.has_best_move);
    out_ptr[13] = @intFromBool(result.completed);
    out_ptr[14] = @truncate(result.pv.len);
    out_ptr[15] = @truncate(result.pv.len >> 8);
    for (result.pv.items[0..result.pv.len], 0..) |move, index| {
        const offset = 16 + index * 4;
        out_ptr[offset] = @intCast('a' + move.from.col);
        out_ptr[offset + 1] = @intCast('0' + move.from.row);
        out_ptr[offset + 2] = @intCast('a' + move.to.col);
        out_ptr[offset + 3] = @intCast('0' + move.to.row);
    }
    return 0;
}

fn searchAndWriteDetailed(engine: *core.Engine, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const result = search.searchEngine(engine, .{ .depth = depth, .nodes = nodes, .progress = detailedProgress });
    const required = detailed_header_size + result.pv.len * 4 + result.trace_len * detailed_trace_size;
    if (out_cap < required) return -2;
    writeI32(out_ptr, 0, result.score);
    writeU32(out_ptr, 4, result.depth);
    writeU32(out_ptr, 8, result.nodes);
    out_ptr[12] = @intFromBool(result.has_best_move);
    out_ptr[13] = @intFromBool(result.completed);
    writeU16(out_ptr, 14, @intCast(result.pv.len));
    writeU16(out_ptr, 16, @intCast(result.trace_len));
    writeU16(out_ptr, 18, detailed_format_version);
    writeU32(out_ptr, 20, @intCast(required));
    var offset: usize = detailed_header_size;
    for (result.pv.items[0..result.pv.len]) |move| {
        writeMove(out_ptr, offset, move);
        offset += 4;
    }
    for (result.trace[0..result.trace_len]) |entry| {
        writeU32(out_ptr, offset, entry.depth);
        writeI32(out_ptr, offset + 4, entry.score);
        writeU32(out_ptr, offset + 8, entry.nodes);
        writeMove(out_ptr, offset + 12, entry.best_move);
        out_ptr[offset + 16] = @intFromBool(entry.has_best_move);
        out_ptr[offset + 17] = 0;
        out_ptr[offset + 18] = 0;
        out_ptr[offset + 19] = 0;
        offset += detailed_trace_size;
    }
    return 0;
}

const root_header_size = 24;
const root_entry_size = 8;
const root_format_version = 1;

fn searchRootAndWrite(engine: *core.Engine, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const result = search.searchEngine(engine, .{ .depth = depth, .nodes = nodes });
    const required = root_header_size + result.root_len * root_entry_size;
    if (out_cap < required) return -2;
    writeI32(out_ptr, 0, result.score);
    writeU32(out_ptr, 4, result.depth);
    writeU32(out_ptr, 8, result.nodes);
    out_ptr[12] = @intFromBool(result.has_best_move);
    out_ptr[13] = @intFromBool(result.completed);
    writeU16(out_ptr, 14, @intCast(result.root_len));
    writeU16(out_ptr, 16, @intFromBool(result.root_truncated));
    writeU16(out_ptr, 18, root_format_version);
    writeU32(out_ptr, 20, @intCast(required));
    var offset: usize = root_header_size;
    for (result.root_moves[0..result.root_len]) |entry| {
        writeI32(out_ptr, offset, entry.score);
        writeMove(out_ptr, offset + 4, entry.move);
        offset += root_entry_size;
    }
    return 0;
}

export fn eleeye_search(fen_ptr: [*]const u8, fen_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return -1;
    return searchAndWrite(&engine, depth, nodes, out_ptr, out_cap);
}

export fn eleeye_search_detailed(fen_ptr: [*]const u8, fen_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return -1;
    return searchAndWriteDetailed(&engine, depth, nodes, out_ptr, out_cap);
}

// History payload: start FEN, newline, then zero or more coordinate moves separated by newlines.
fn searchHistoryAndWrite(data: []const u8, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize, detailed: bool) i32 {
    const separator = std.mem.indexOfScalar(u8, data, '\n') orelse return -1;
    var engine = core.Engine{};
    if (!engine.resetFen(data[0..separator])) return -1;
    var rest = data[separator + 1 ..];
    while (rest.len > 0) {
        const end = std.mem.indexOfScalar(u8, rest, '\n') orelse rest.len;
        const text = rest[0..end];
        if (text.len != 0) {
            const move = core.moveFromStr(text) orelse return -2;
            if (!engine.applyMove(move).ok) return -3;
        }
        if (end == rest.len) break;
        rest = rest[end + 1 ..];
    }
    if (detailed) return searchAndWriteDetailed(&engine, depth, nodes, out_ptr, out_cap);
    return searchAndWrite(&engine, depth, nodes, out_ptr, out_cap);
}

export fn eleeye_search_history(data_ptr: [*]const u8, data_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    return searchHistoryAndWrite(data_ptr[0..data_len], depth, nodes, out_ptr, out_cap, false);
}

export fn eleeye_search_history_detailed(data_ptr: [*]const u8, data_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    return searchHistoryAndWrite(data_ptr[0..data_len], depth, nodes, out_ptr, out_cap, true);
}

fn searchRootHistoryAndWrite(data: []const u8, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const separator = std.mem.indexOfScalar(u8, data, '\n') orelse return -1;
    var engine = core.Engine{};
    if (!engine.resetFen(data[0..separator])) return -1;
    var rest = data[separator + 1 ..];
    while (rest.len > 0) {
        const end = std.mem.indexOfScalar(u8, rest, '\n') orelse rest.len;
        const text = rest[0..end];
        if (text.len != 0) {
            const move = core.moveFromStr(text) orelse return -2;
            if (!engine.applyMove(move).ok) return -3;
        }
        if (end == rest.len) break;
        rest = rest[end + 1 ..];
    }
    return searchRootAndWrite(&engine, depth, nodes, out_ptr, out_cap);
}

export fn eleeye_search_root(fen_ptr: [*]const u8, fen_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return -1;
    return searchRootAndWrite(&engine, depth, nodes, out_ptr, out_cap);
}

export fn eleeye_search_history_root(data_ptr: [*]const u8, data_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    return searchRootHistoryAndWrite(data_ptr[0..data_len], depth, nodes, out_ptr, out_cap);
}

test "WASM history search ABI" {
    var payload: [512]u8 = undefined;
    const moves = "b7b8\na0a1\nb8b7\na1a0";
    const text = core.initial_fen ++ "\n" ++ moves;
    @memcpy(payload[0..text.len], text);
    var output: [2048]u8 = undefined;
    const status = eleeye_search_history(&payload, text.len, 2, 100000, &output, output.len);
    try @import("std").testing.expectEqual(@as(i32, 0), status);
}

test "WASM detailed search trace ABI" {
    const text = core.initial_fen ++ "\n";
    var payload: [128]u8 = undefined;
    @memcpy(payload[0..text.len], text);
    var output: [4096]u8 = undefined;
    const status = eleeye_search_history_detailed(&payload, text.len, 2, 100000, &output, output.len);
    try @import("std").testing.expectEqual(@as(i32, 0), status);
    const trace_len = @as(usize, output[16]) | (@as(usize, output[17]) << 8);
    const pv_len = @as(usize, output[14]) | (@as(usize, output[15]) << 8);
    try @import("std").testing.expect(trace_len > 0);
    try @import("std").testing.expect(24 + pv_len * 4 + trace_len * 20 <= output.len);
}

test "WASM evaluate ABI" {
    var input: [128]u8 = undefined;
    @memcpy(input[0..core.initial_fen.len], core.initial_fen);
    const score = eleeye_evaluate(&input, core.initial_fen.len);
    try @import("std").testing.expect(@abs(score) < core.mate_value);
    const bad = "not a fen";
    try @import("std").testing.expectEqual(core.infinity, eleeye_evaluate(bad.ptr, bad.len));
}

test "WASM legal move ABI" {
    var input: [128]u8 = undefined;
    @memcpy(input[0..core.initial_fen.len], core.initial_fen);
    var output: [1024]u8 = undefined;
    const count = eleeye_legal_moves(&input, core.initial_fen.len, &output, output.len);
    try @import("std").testing.expectEqual(@as(i32, 44), count);
}
