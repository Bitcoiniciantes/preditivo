"use client";

import { useState } from "react";
import { OrbitalMenu } from "../components/orbital-menu/OrbitalMenu";
import { cardNavItems } from "../components/orbital-menu/cardNavItems";
import styles from "./preview.module.css";

export default function OrbitalMenuPreview() {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("Nenhum item selecionado");

  return (
    <main className={styles.page}>
      <span className={styles.eyebrow}>LABORATÓRIO DE INTERFACE</span>
      <h1>Menu orbital</h1>
      <p>{selected}</p>
      <button type="button" onClick={() => setOpen(true)}>Abrir prévia</button>
      <OrbitalMenu
        open={open}
        items={cardNavItems}
        onClose={() => setOpen(false)}
        onSelect={(item) => {
          setSelected(`Selecionado: ${item.label}`);
          setOpen(false);
        }}
      />
    </main>
  );
}
