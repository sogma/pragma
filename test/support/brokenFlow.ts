// A Flow file whose graph block isn't JSON: a runner refuses it, never reads
// it as an empty graph.
export const BROKEN_FLOW = `<!DOCTYPE html>
<html data-format="flow" data-format-version="1.0">
<head>
  <title>Broken</title>
  <script type="application/json" data-role="graph">{"nodes": [</script>
</head>
</html>
`;
