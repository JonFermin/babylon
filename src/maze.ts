export interface MazeCell {
  x: number;
  y: number;
  walls: { north: boolean; south: boolean; east: boolean; west: boolean };
  visited: boolean;
}

export function generateMaze(width: number, height: number): MazeCell[][] {
  // Initialize grid
  const grid: MazeCell[][] = [];
  for (let y = 0; y < height; y++) {
    grid[y] = [];
    for (let x = 0; x < width; x++) {
      grid[y][x] = {
        x,
        y,
        walls: { north: true, south: true, east: true, west: true },
        visited: false,
      };
    }
  }

  // Recursive backtracker
  const stack: MazeCell[] = [];
  const start = grid[0][0];
  start.visited = true;
  stack.push(start);

  while (stack.length > 0) {
    const current = stack[stack.length - 1];
    const neighbors = getUnvisitedNeighbors(current, grid, width, height);

    if (neighbors.length === 0) {
      stack.pop();
    } else {
      const next = neighbors[Math.floor(Math.random() * neighbors.length)];
      removeWalls(current, next);
      next.visited = true;
      stack.push(next);
    }
  }

  return grid;
}

function getUnvisitedNeighbors(
  cell: MazeCell,
  grid: MazeCell[][],
  width: number,
  height: number
): MazeCell[] {
  const { x, y } = cell;
  const neighbors: MazeCell[] = [];

  if (y > 0 && !grid[y - 1][x].visited) neighbors.push(grid[y - 1][x]);
  if (y < height - 1 && !grid[y + 1][x].visited) neighbors.push(grid[y + 1][x]);
  if (x > 0 && !grid[y][x - 1].visited) neighbors.push(grid[y][x - 1]);
  if (x < width - 1 && !grid[y][x + 1].visited) neighbors.push(grid[y][x + 1]);

  return neighbors;
}

function removeWalls(a: MazeCell, b: MazeCell): void {
  const dx = a.x - b.x;
  const dy = a.y - b.y;

  if (dx === 1) {
    a.walls.west = false;
    b.walls.east = false;
  } else if (dx === -1) {
    a.walls.east = false;
    b.walls.west = false;
  }

  if (dy === 1) {
    a.walls.north = false;
    b.walls.south = false;
  } else if (dy === -1) {
    a.walls.south = false;
    b.walls.north = false;
  }
}
