    /**
     * Myers' O(ND) line diff. A set comparison reports a reordered line as a
     * removal, and a two-ended trim reports repeated lines at the wrong place;
     * this keeps the real longest common subsequence, so both are accurate.
     */
    function pilotDiffOps(before, after) {
      const n = before.length
      const m = after.length
      const max = n + m
      if (max === 0) return []
      const offset = max + 1
      const v = new Int32Array(2 * max + 3).fill(-1)
      v[offset + 1] = 0
      const trace = []
      for (let d = 0; d <= max; d += 1) {
        trace.push(v.slice())
        for (let k = -d; k <= d; k += 2) {
          const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1
          let y = x - k
          while (x < n && y < m && before[x] === after[y]) { x += 1; y += 1 }
          v[offset + k] = x
          if (x >= n && y >= m) return pilotDiffBacktrack(trace, before, after, offset, d)
        }
      }
      return []
    }

    function pilotDiffBacktrack(trace, before, after, offset, distance) {
      const ops = []
      let x = before.length
      let y = after.length
      for (let d = distance; d >= 0; d -= 1) {
        const v = trace[d]
        const k = x - y
        const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
        const previousK = down ? k + 1 : k - 1
        const previousX = v[offset + previousK]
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
