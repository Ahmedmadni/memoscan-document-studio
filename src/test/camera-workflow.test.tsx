import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "fake-indexeddb/auto";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as captureStorage from "@/lib/db";
import { ImagePickers } from "@/components/ImagePickers";
import { I18nProvider } from "@/lib/i18n";

vi.mock("@/lib/imaging", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/imaging")>();
  return {
    ...actual,
    loadImageCanvas: vi.fn(async () => document.createElement("canvas")),
    processPage: vi.fn(() => document.createElement("canvas")),
  };
});
beforeEach(async () => {
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("File", NodeFile);
  await captureStorage.deleteCaptureDraft("scan");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openCamera(
  onFiles = vi.fn(),
  options: { getUserMedia?: () => Promise<unknown>; firstFrame?: boolean } = {},
) {
  const stop = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: options.getUserMedia ?? vi.fn(async () => ({ getTracks: () => [{ stop }] })),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/jpeg;base64,dGVzdA==",
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:camera");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  render(
    <I18nProvider>
      <ImagePickers onFiles={onFiles} />
    </I18nProvider>,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "التقاط بالكاميرا" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "التقاط بالكاميرا" }));
  const video = document.querySelector("video");
  if (!video) throw new Error("Missing camera video");
  Object.defineProperty(video, "videoWidth", { value: 640, configurable: true });
  Object.defineProperty(video, "videoHeight", { value: 480, configurable: true });
  if (options.firstFrame !== false) {
    Object.defineProperty(video, "readyState", { value: 2, configurable: true });
    fireEvent.canPlay(video);
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
  }
  return { video, stop, onFiles };
}

describe("camera review lifecycle", () => {
  it("waits for the first usable frame, not just a granted camera stream", async () => {
    const { video } = await openCamera(vi.fn(), { firstFrame: false });
    await waitFor(() => expect(video.srcObject).toBeTruthy());
    expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeDisabled();
    Object.defineProperty(video, "readyState", { value: 2 });
    fireEvent.loadedData(video);
    expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled();
  });

  it("explains denied permission and recovers only after a user requests retry", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"))
      .mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] });
    const { video } = await openCamera(vi.fn(), { firstFrame: false, getUserMedia });
    expect(await screen.findByRole("alert")).toHaveTextContent(/إذن الكاميرا غير متاح/);
    expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeDisabled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    Object.defineProperty(video, "readyState", { value: 2 });
    fireEvent.click(screen.getByRole("button", { name: "إعادة فتح الكاميرا" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("stops an interrupted stream without losing an already captured page", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const stopped = vi.fn();
    const track = Object.assign(new EventTarget(), { stop: stopped, readyState: "live" });
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getVideoTracks: () => [track],
    }));
    await openCamera(vi.fn(), { getUserMedia });
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    const review = screen.getByRole("button", { name: "مراجعة الصفحات" });
    await waitFor(() => expect(review).toBeEnabled());
    act(() => track.dispatchEvent(new Event("ended")));
    expect(await screen.findByRole("alert")).toHaveTextContent(/الصفحات الملتقطة باقية/);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeDisabled();
    fireEvent.click(review);
    expect(await screen.findByRole("button", { name: "صفحة 1" })).toBeInTheDocument();
  });

  it("automatically captures a stable different document without repeating the same one", async () => {
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation((callback) => callback(new Blob(["image"], { type: "image/jpeg" })));
    const { video } = await openCamera();
    Object.defineProperty(video, "readyState", { value: 2 });
    const imaging = await import("@/lib/imaging");
    vi.spyOn(imaging, "detectDocument").mockReturnValue({
      corners: imaging.FULL_CORNERS,
      detected: true,
      method: "brightness",
    });
    vi.spyOn(imaging, "warpPerspective").mockImplementation(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      return canvas;
    });
    let second = false;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4).fill(230);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const gx = Math.floor((x * 64) / width);
            const gy = Math.floor((y * 64) / height);
            const ink = second
              ? gx >= 8 && gx < 56 && (gx - 8) % 5 === 0 && gy >= 5 && gy < 59
              : gy >= 8 && gy < 56 && (gy - 8) % 5 === 0 && gx >= 6 && gx < 57;
            if (ink) data.fill(35, (y * width + x) * 4, (y * width + x + 1) * 4);
          }
        }
        return { data };
      }),
    } as unknown as CanvasRenderingContext2D);
    fireEvent.click(screen.getByRole("button", { name: "التلقائي: إيقاف" }));
    await waitFor(() => expect(encode).toHaveBeenCalledTimes(1), { timeout: 5000 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2600));
    });
    expect(encode).toHaveBeenCalledTimes(1);
    second = true;
    await waitFor(() => expect(encode).toHaveBeenCalledTimes(2), { timeout: 5000 });
  }, 20000);

  it("warns about a repeated page without preventing its approval", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    await openCamera();
    const imaging = await import("@/lib/imaging");
    vi.spyOn(imaging, "warpPerspective").mockImplementation(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      return canvas;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4).fill(230);
        for (let y = 12; y < Math.min(50, height); y += 5) {
          data.fill(40, (y * width + 10) * 4, (y * width + Math.min(52, width)) * 4);
        }
        return { data };
      }),
    } as unknown as CanvasRenderingContext2D);
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    fireEvent.click(screen.getByRole("button", { name: "صفحة 2" }));
    await waitFor(() => expect(screen.getByText(/صفحة مشابهة سبق تصويرها/)).toBeInTheDocument());
    const approve = screen.getByRole("button", { name: "اعتماد الصفحة" });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/2)" })).toBeDisabled();
  });

  it("restores the capture and its approval after the workspace remounts", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const putCaptureDraft = captureStorage.putCaptureDraft;
    let releaseApproval!: () => void;
    const approvalGate = new Promise<void>((resolve) => {
      releaseApproval = resolve;
    });
    vi.spyOn(captureStorage, "putCaptureDraft").mockImplementation(async (draft) => {
      if (draft.items.some((item) => item.approved)) await approvalGate;
      await putCaptureDraft(draft);
    });
    await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "مراجعة الصفحات" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "اعتماد الصفحة" })).toBeEnabled(),
    );
    await screen.findByText("الجلسة محفوظة؛ يمكنك إغلاق الكاميرا واستكمالها لاحقا");
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الصفحة" }));
    expect(screen.getByRole("status")).not.toHaveTextContent("الجلسة محفوظة");
    expect((await captureStorage.getCaptureDraft("scan"))?.items[0].approved).toBe(false);
    releaseApproval();
    await waitFor(() =>
      expect(
        screen.getByText("الجلسة محفوظة؛ يمكنك إغلاق الكاميرا واستكمالها لاحقا"),
      ).toBeInTheDocument(),
    );
    expect((await captureStorage.getCaptureDraft("scan"))?.items[0].approved).toBe(true);
    cleanup();
    await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "تم اعتماد الصفحة" })).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/1)" })).toBeEnabled();
  });
  it("retains a rejected import in the draft for retry", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const onFiles = vi.fn(async (files: File[]) => files);
    await openCamera(onFiles);
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "مراجعة الصفحات" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "اعتماد الصفحة" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الصفحة" }));
    fireEvent.click(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/1)" }));
    await waitFor(() =>
      expect(
        screen.getByText("بعض الصفحات لم تضف. بقيت في المسودة لتعيد المحاولة."),
      ).toBeInTheDocument(),
    );
    expect(onFiles).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/1)" })).toBeEnabled();
  });
  it("captures two pages without review interruption and imports only after both approvals", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const { video, onFiles, stop } = await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    expect(document.querySelector("video")).toBe(video);
    expect(screen.queryByRole("button", { name: "اعتماد الصفحة" })).toBeNull();
    expect(onFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (0/2)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "صفحة 2" }));
    expect(screen.getByRole("button", { name: "صفحة 2" })).toHaveAttribute("aria-pressed", "true");
    expect(video).not.toBeVisible();
    const approve = screen.getByRole("button", { name: "اعتماد الصفحة" });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/2)" })).toBeDisabled(),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "اعتماد الصفحة" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الصفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (2/2)" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (2/2)" }));
    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0]).toHaveLength(2);
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });
  it("keeps the same live video when accepting a multi-shot review", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const { video, stop } = await openCamera();
    const stream = video.srcObject;
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "مراجعة الصفحات" })).toBeEnabled(),
    );
    expect(screen.queryByRole("button", { name: "اعتماد الصفحة" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "اعتماد الصفحة" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الصفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "تم اعتماد الصفحة" })).toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "متابعة التصوير" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    expect(document.querySelector("video")).toBe(video);
    expect(video.srcObject).toBe(stream);
    expect(stop).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "مراجعة الصفحات" })).toBeEnabled();
  });

  it("ignores an encoded capture after the camera is closed", async () => {
    let complete: BlobCallback | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
      complete = callback;
    });
    await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    fireEvent.click(screen.getAllByRole("button", { name: "إلغاء" })[0]);
    complete?.(new Blob(["image"], { type: "image/jpeg" }));
    fireEvent.click(screen.getByRole("button", { name: "التقاط بالكاميرا" }));
    const reopened = document.querySelector("video");
    if (!reopened) throw new Error("Missing reopened camera video");
    Object.defineProperties(reopened, {
      videoWidth: { value: 640 },
      videoHeight: { value: 480 },
      readyState: { value: 2 },
    });
    fireEvent.canPlay(reopened);
    await waitFor(() => expect(screen.getByRole("button", { name: "التقاط صفحة" })).toBeEnabled());
    expect(screen.queryByRole("img", { name: "صفحة" })).toBeNull();
  });

  it("edits a captured page before approval and keeps that edit when approving the batch", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(new Blob(["image"], { type: "image/jpeg" })),
    );
    const { onFiles } = await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "التقاط صفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "مراجعة الصفحات" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "مراجعة الصفحات" }));
    fireEvent.click(screen.getByRole("button", { name: "تحرير" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "حفظ" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "التحسين" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "تبييض الورقة" }));
    fireEvent.click(screen.getByRole("switch", { name: "تسوية حواف الورق المموج" }));
    fireEvent.click(screen.getByRole("button", { name: "حفظ" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "حفظ" })).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "اعتماد الصفحة" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الصفحة" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/1)" })).toBeEnabled(),
    );
    const { processPage } = await import("@/lib/imaging");
    expect(processPage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        filter: "paper",
        curvedEdges: true,
      }),
      1000,
    );
    fireEvent.click(screen.getByRole("button", { name: "إضافة الصفحات المعتمدة (1/1)" }));
    await waitFor(() => expect(onFiles).toHaveBeenCalledOnce());
    const [[files, edits]] = onFiles.mock.calls;
    expect(files).toHaveLength(1);
    expect(edits.get(files[0])).toMatchObject({ filter: "paper", curvedEdges: true });
  });
});
