export default function HomePage() {
  return (
    <main className="page">
      <section className="hero">
        <div className="badge">NBCLI · Project instructions</div>
        <h1>North Star Build</h1>
        <p>
          Give Claude Code, Cursor and Codex the same project rules. Preview the files first, then
          decide what to write.
        </p>
        <div className="cta">
          <a className="primary" href="#preview">
            Preview the setup
          </a>
          <a className="ghost" href="#handoff">
            See a handoff
          </a>
        </div>
      </section>

      <section className="preview" id="preview" tabIndex={-1}>
        <h2>Preview before writing</h2>
        <p>
          With a reviewed build of NBCLI, run this from the project root. The dry run lists proposed
          changes and leaves the project files alone. For a source build, replace <code>nsb</code>{' '}
          with <code>node</code> followed by the full path to <code>packages/cli/dist/cli.js</code>.
        </p>
        <pre>
          <code>
            nsb init <span>--dry-run</span> <span>--yes</span> <span>--profile</span> professional{' '}
            <span>--tools</span> <span>claude,cursor,codex</span>
          </code>
        </pre>
        <p>
          Look for CLAUDE.md, Cursor rules and AGENTS.md. Check for edits you need to keep.
          Generated instructions guide a reader. A host has to run a check and honor its result to
          block an action.
        </p>
      </section>

      <section className="workflow" id="handoff" tabIndex={-1}>
        <div>
          <h2>Try a TruthStar handoff</h2>
          <p>
            Give the next reader the current source and a short note. In this example, a draft
            points to the wrong category in Master Build Framework v2.5.
          </p>
        </div>
        <ol>
          <li>
            <span aria-hidden="true">01</span>
            <strong>Scope</strong>
            <p>Check whether the draft sends someone adding payments to the right section.</p>
          </li>
          <li>
            <span aria-hidden="true">02</span>
            <strong>Evidence</strong>
            <p>The draft says 49. That covers dashboards. Payments &amp; Billing is 51.</p>
          </li>
          <li>
            <span aria-hidden="true">03</span>
            <strong>Decision</strong>
            <p>The route fails. Hold publication until the owner approves the corrected draft.</p>
          </li>
          <li>
            <span aria-hidden="true">04</span>
            <strong>Next</strong>
            <p>The author corrects the route. A second reader checks the destination heading.</p>
          </li>
        </ol>
        <details>
          <summary>What if the author changes 49 to 51?</summary>
          <p>
            The heading at 51 matches Payments &amp; Billing. The route passes. Publication stays on
            hold until the owner approves it.
          </p>
        </details>
      </section>

      <section className="cta-final">
        <h2>Start from the source</h2>
        <p>
          Build NBCLI from the repository or follow the routing table to the relevant section of the
          framework.
        </p>
        <div className="cta">
          <a
            className="primary"
            href="https://github.com/Navigata1/NBCLI/blob/main/README_REPO.md#develop"
          >
            Open the build guide
          </a>
          <a className="ghost" href="https://github.com/Navigata1/NBB/blob/main/BRIDGE.md">
            Browse NBB routes
          </a>
        </div>
      </section>
    </main>
  );
}
