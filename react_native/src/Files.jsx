import { LoadingMark } from "./BrandMark";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { Button, Label, Field, Row, Sheet } from "./ui";

export default function Files({ project, request, close, navigationRef }) {
  const [root, R] = useState(0),
    [folder, F] = useState(""),
    [query, Q] = useState(""),
    [search, S] = useState(null);
  const [rows, rowsSet] = useState([]),
    [next, N] = useState(null),
    [file, open] = useState(null),
    [draft, edit] = useState("");
  const [busy, B] = useState(false),
    [error, E] = useState(""),
    [confirm, C] = useState(null),
    [notice, note] = useState("");
  const seq = useRef(0);
  async function run(body, accept) {
    const id = ++seq.current;
    B(true);
    E("");
    note("");
    try {
      const result = await request("file", {
        body: { projectId: project.id, rootIndex: root, ...body },
      });
      if (id === seq.current) accept(result);
    } catch (e) {
      if (id === seq.current) E(e.message);
    } finally {
      if (id === seq.current) B(false);
    }
  }
  function list(path, term = null, offset = null, rootIndex = root) {
    return run(
      {
        action: term ? "search" : "list",
        path,
        rootIndex,
        ...(term ? { query: term } : {}),
        ...(offset != null ? { offset } : {}),
      },
      (r) => {
        F(path);
        S(term);
        open(null);
        R(rootIndex);
        rowsSet((old) => (offset == null ? r.entries : [...old, ...r.entries]));
        N(r.nextOffset ?? null);
        if (r.truncated) note("Search reached its result limit.");
      },
    );
  }
  function read(path) {
    run({ action: "read", path }, (r) => {
      open({ ...r, path });
      edit(r.content);
    });
  }
  function save() {
    run(
      {
        action: "write",
        path: file.path,
        revision: file.revision,
        content: draft,
      },
      (r) => {
        open({ ...file, content: draft, revision: r.revision });
        note("Saved");
      },
    );
  }
  function guard(action) {
    if (file && draft !== file.content) C(() => action);
    else action();
  }
  function back() {
    if (confirm) C(null);
    else if (file)
      guard(() => {
        open(null);
        note("");
        E("");
      });
    else if (folder || search)
      list(search ? folder : folder.split("/").slice(0, -1).join("/"));
    else close();
    return true;
  }
  useEffect(() => {
    list("");
    return () => {
      seq.current++;
    };
  }, [project.id]);
  useLayoutEffect(() => {
    navigationRef.current = {back, guard};
    return () => {
      navigationRef.current = null;
    };
  });
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 18, gap: 12 }}
    >
      <Row>
        <Button onPress={back}>Back</Button>
        <Label variant="heading">{project.name}</Label>
      </Row>
      {busy && <LoadingMark label="Working with project files" />}
      {project.rootPaths?.length > 1 && (
        <Row>
          {project.rootPaths.map((r, i) => (
            <Button
              key={i}
              selected={i === root}
              disabled={busy}
              onPress={() => guard(() => list("", null, null, i))}
            >
              {r}
            </Button>
          ))}
        </Row>
      )}
      <Label variant="muted">
        {[project.rootPaths?.[root], file?.path || folder]
          .filter(Boolean)
          .join("/")}
      </Label>
      {file ? (
        <>
          <Field
            label="File contents"
            multiline
            editable={!busy && file.writable}
            value={draft}
            onChangeText={edit}
            style={{ minHeight: 280, fontFamily: "monospace" }}
          />
          <Button
            primary
            disabled={!file.writable || busy || draft === file.content}
            onPress={save}
          >
            Save file
          </Button>
        </>
      ) : (
        <>
          <Field
            label="Search files"
            value={query}
            onChangeText={Q}
            onSubmitEditing={() => list(folder, query.trim() || null)}
          />
          <Row>
            <Button
              disabled={busy}
              onPress={() => list(folder, query.trim() || null)}
            >
              Search
            </Button>
            {search && (
              <Button
                onPress={() => {
                  Q("");
                  list(folder);
                }}
              >
                Clear
              </Button>
            )}
          </Row>
          {rows.map((r) => (
            <Button
              key={r.path}
              disabled={busy}
              style={{ alignItems: "flex-start" }}
              onPress={() =>
                r.kind === "directory" ? list(r.path) : read(r.path)
              }
            >
              {r.kind === "directory" ? "▸ " : ""}
              {search ? r.path : r.name}
            </Button>
          ))}
          {!busy && !error && !rows.length && (
            <Label variant="muted">No files found</Label>
          )}
          {next != null && (
            <Button onPress={() => list(folder, search, next)} disabled={busy}>
              Load more
            </Button>
          )}
        </>
      )}
      {!!error && <Label variant="error">{error}</Label>}
      {!!notice && <Label>{notice}</Label>}
      {confirm && (
        <Sheet title="Discard unsaved edits?" close={() => C(null)}>
          <Button
            onPress={() => {
              const action = confirm;
              C(null);
              action();
            }}
          >
            Discard edits
          </Button>
        </Sheet>
      )}
    </ScrollView>
  );
}
