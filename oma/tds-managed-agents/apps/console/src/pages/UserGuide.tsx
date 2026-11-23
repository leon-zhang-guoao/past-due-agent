export function UserGuide() {
  return (
    <div className="h-full min-h-0 overflow-hidden bg-background">
      <iframe
        title="OMA User Guide"
        src="/user-guide.html"
        className="h-full min-h-[calc(100vh-5rem)] w-full border-0"
      />
    </div>
  );
}
