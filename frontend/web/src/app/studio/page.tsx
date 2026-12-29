"use client";

import { useEffect, useState } from "react";
import { ModuleKey, modulesApi, STUDIO_URL } from "@/lib/api";
import { LoadingCard } from "../loading-card";
import { Icon } from "../_shell/icons";
import { useRequireUser } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Empty, Row } from "../_ui/parts";

// Module VIDEO_STUDIO: the way to the video editor (OpenReel Video, MIT),
// served apart on studio.viewzo.app. Editing and export run in the
// browser, nothing goes through Viewzo's servers.
export default function StudioPage() {
  const user = useRequireUser();
  const [modules, setModules] = useState<ModuleKey[] | null>(null);

  useEffect(() => {
    modulesApi.enabled().then(setModules, () => setModules([]));
  }, []);

  if (!user || !modules) return <LoadingCard />;

  if (!modules.includes("VIDEO_STUDIO")) {
    return (
      <div className="page">
        <PageHead title="Studio vidéo" />
        <Empty icon="play" title="Le Studio vidéo n’est pas ouvert pour le moment">
          <p>Reviens bientôt : l’équipe Viewzo l’ouvrira ici.</p>
        </Empty>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead
        title="Studio vidéo"
        hint="Coupe, titre et exporte tes vidéos avant de les publier, sans rien installer."
      >
        <a
          className="button"
          href={STUDIO_URL}
          target="_blank"
          rel="noopener"
        >
          <Icon name="play" size={18} />
          Ouvrir le studio
        </a>
      </PageHead>

      <section className="panel">
        <h2>Ce que tu peux faire</h2>
        <ul className="list">
          <Row
            icon="play"
            title="Monter sur une timeline"
            detail="Plusieurs pistes vidéo, audio, image et texte. Couper, découper, accélérer, ralentir."
          />
          <Row
            icon="photo"
            title="Formats prêts pour les réseaux"
            detail="Portrait 1080 × 1920 pour TikTok, Reels, Shorts et Statut WhatsApp, paysage pour YouTube, carré pour Instagram et Facebook."
          />
          <Row
            icon="chat"
            title="Textes, sous-titres et transitions"
            detail="Titres animés, sous-titres mot à mot, fondus, effets et réglages de couleur."
          />
          <Row
            icon="down"
            title="Export en MP4 sur ton appareil"
            detail="La vidéo reste chez toi. Tu l’envoies ensuite comme d’habitude dans ta tâche ou ta campagne."
          />
        </ul>
      </section>

      <p className="hint">
        Le studio s’ouvre dans un nouvel onglet. Il marche sur ordinateur avec
        Chrome, Edge, Firefox ou Safari récents ; sur téléphone, utilise le
        studio de l’appli Viewzo. Basé sur{" "}
        <a
          href="https://github.com/Augani/openreel-video"
          target="_blank"
          rel="noopener"
        >
          OpenReel Video
        </a>{" "}
        (licence MIT).
      </p>
    </div>
  );
}
