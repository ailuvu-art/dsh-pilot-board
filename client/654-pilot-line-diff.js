    /**
     * Myers' O(ND) line diff. A set comparison reports a reordered line as a
     * removal, and a two-ended trim reports repeated lines at the wrong place;
     * this keeps the real longest common subsequence, so both are accurate.
     *
     * Each step keeps only the diagonals its backtrack reads (2d+3 cells, so
     * about D² in total, not D·(N+M)), and the whole trace is capped: past
     * {@link PILOT_DIFF_BUDGET} cells the answer is `null` ("too large to diff
     * here") rather than a memory spike on the board's main thread.
     */
    const PILOT_DIFF_BUDGET = 4_000_000 // Int32 cells: at most 16 MB, and an edit distance of about 2,000 lines
    function pilotDiffOps(before, after) {
      const n = before.length
      const m = after.length
      const max = n + m
      if (max === 0) return []
      const offset = max + 1
      const v = new Int32Array(2 * max + 3).fill(-1)
      v[offset + 1] = 0
      const trace = []
      let stored = 0
      for (let d = 0; d <= max; d += 1) {
        stored += 2 * d + 3
        if (stored > PILOT_DIFF_BUDGET) return null
        // Diagonals -(d+1)..d+1: everything the backtrack of step d reads.
        trace.push(v.slice(offset - d - 1, offset + d + 2))
        for (let k = -d; k <= d; k += 2) {
          const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1
          let y = x - k
          while (x < n && y < m && before[x] === after[y]) { x += 1; y += 1 }
          v[offset + k] = x
          if (x >= n && y >= m) return pilotDiffBacktrack(trace, before, after, d)
        }
      }
      return []
    }

    function pilotDiffBacktrack(trace, before, after, distance) {
      const ops = []
      let x = before.length
      let y = after.length
      for (let d = distance; d >= 0; d -= 1) {
        const row = trace[d]
        const at = k => row[k + d + 1]
        const k = x - y
        const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
        const previousK = down ? k + 1 : k - 1
        const previousX = at(previousK)
        const previousY = previousX - previousK
        while (x > previousX && y > previousY) {
          ops.push({ kind: 'context', text: before[x - 1] })
          x -= 1
          y -= 1
        }
        if (d === 0) break
        if (x === previousX) { ops.push({ kind: 'add', text: after[y - 1] }); y -= 1 }
        else { ops.push({ kind: 'del', text: before[x - 1] }); x -= 1 }
      }
      return ops.reverse()
    }

    /** Emit unified hunks with two context lines, merging overlapping context. */
    function pilotDiffHunks(before, after, oldOffset = 0, newOffset = 0) {
      const lines = pilotDiffOps(before, after)
      if (lines === null) return null
      const spans = []
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].kind === 'context') continue
        const start = Math.max(0, i - 2)
        const end = Math.min(lines.length, i + 3)
        const previous = spans.at(-1)
        if (previous && start <= previous.end) previous.end = end
        else spans.push({ start, end })
      }
      let oldPosition = 0
      let newPosition = 0
      let cursor = 0
      return spans.map(({ start, end }) => {
        while (cursor < start) {
          if (lines[cursor].kind !== 'add') oldPosition += 1
          if (lines[cursor].kind !== 'del') newPosition += 1
          cursor += 1
        }
        const hunk = lines.slice(start, end)
        const oldCount = hunk.reduce((count, line) => count + Number(line.kind !== 'add'), 0)
        const newCount = hunk.reduce((count, line) => count + Number(line.kind !== 'del'), 0)
        const header = `@@ -${oldOffset + oldPosition + Number(oldCount > 0)},${oldCount} +${newOffset + newPosition + Number(newCount > 0)},${newCount} @@`
        oldPosition += oldCount
        newPosition += newCount
        cursor = end
        return { header, lines: hunk }
      })
    }
