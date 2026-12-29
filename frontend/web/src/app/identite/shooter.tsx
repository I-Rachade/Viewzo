"use client";

import { useEffect, useRef, useState } from "react";
import { snapshot } from "./shrink";

/**
 * One photo: the phone's own camera, the computer's webcam, or a file.
 * Asked for the camera only once the person presses the button.
 */
export function Shooter({
  selfie,
  photo,
  onPhoto,
}: {
  selfie: boolean;
  // The photo already taken, to look at before going on.
  photo: string | undefined;
  onPhoto: (photo: Blob) => void;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
    // The camera's light goes off with the picture taken or the page left.
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [stream]);

  async function start() {
    setProblem(null);
    // A phone's own camera app takes far better pictures than the page can.
    if (window.matchMedia("(pointer: coarse)").matches) {
      camera.current?.click();
      return;
    }
    try {
      setStream(
        await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            facingMode: selfie ? "user" : "environment",
          },
        }),
      );
    } catch {
      setProblem(
        "La caméra ne s’ouvre pas. Choisis un fichier, ou continue sur ton téléphone.",
      );
    }
  }

  async function shoot() {
    const taken = video.current && (await snapshot(video.current));
    if (!taken) return;
    setStream(null);
    onPhoto(taken);
  }

  function pick(input: HTMLInputElement) {
    const chosen = input.files?.[0];
    // The same file can be chosen again later.
    input.value = "";
    if (!chosen) return;
    setStream(null);
    setProblem(null);
    onPhoto(chosen);
  }

  const shown = !stream && photo;
  return (
    <>
      <div className={`viewfinder${selfie ? " selfie" : ""}`}>
        {stream ? (
          <video ref={video} autoPlay playsInline muted />
        ) : (
          shown && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} alt="Ta photo" />
          )
        )}
        {!shown && (
          <span className="frame">
            {!stream &&
              (selfie
                ? "Place ton visage dans le cadre"
                : "Place ta pièce dans le cadre")}
          </span>
        )}
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="shoot">
        {stream ? (
          <button type="button" onClick={shoot}>
            Prendre la photo
          </button>
        ) : (
          <button
            type="button"
            className={shown ? "secondary" : undefined}
            onClick={start}
          >
            {shown ? "Reprendre" : "Prendre la photo"}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() => file.current?.click()}
        >
          Choisir un fichier
        </button>
      </div>
      <input
        ref={camera}
        type="file"
        hidden
        accept="image/*"
        capture={selfie ? "user" : "environment"}
        onChange={(e) => pick(e.target)}
      />
      <input
        ref={file}
        type="file"
        hidden
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => pick(e.target)}
      />
    </>
  );
}
