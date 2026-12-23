const std = @import("std");
const core = @import("eleeye.zig");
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

export fn eleeye_search(fen_ptr: [*]const u8, fen_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const fen = fen_ptr[0..fen_len];
    var engine = core.Engine{};
    if (!engine.resetFen(fen)) return -1;
    return searchAndWrite(&engine, depth, nodes, out_ptr, out_cap);
}

// History payload: start FEN, newline, then zero or more coordinate moves separated by newlines.
export fn eleeye_search_history(data_ptr: [*]const u8, data_len: usize, depth: u32, nodes: u32, out_ptr: [*]u8, out_cap: usize) i32 {
    const data = data_ptr[0..data_len];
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
    return searchAndWrite(&engine, depth, nodes, out_ptr, out_cap);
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

test "WASM legal move ABI" {
    var input: [128]u8 = undefined;
    @memcpy(input[0..core.initial_fen.len], core.initial_fen);
    var output: [1024]u8 = undefined;
    const count = eleeye_legal_moves(&input, core.initial_fen.len, &output, output.len);
    try @import("std").testing.expectEqual(@as(i32, 44), count);
}
