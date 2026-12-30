import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch field-inset relative inline-flex shrink-0 cursor-pointer items-center rounded-full border outline-none transition-colors duration-150 after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[size=default]:h-7 data-[size=default]:w-12 data-[size=default]:p-[3px] data-[size=sm]:h-5 data-[size=sm]:w-9 data-[size=sm]:p-0.5 data-checked:border-action-edge data-checked:bg-action hover:data-checked:bg-action-hover data-unchecked:border-control-edge data-unchecked:bg-control hover:data-unchecked:border-ring/60 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive motion-reduce:transition-none",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="control-physical pointer-events-none block rounded-full transition-transform duration-150 group-data-[size=default]/switch:size-5 group-data-[size=sm]/switch:size-3.5 group-data-[size=default]/switch:data-checked:translate-x-5 group-data-[size=sm]/switch:data-checked:translate-x-4 group-data-checked/switch:bg-primary group-data-unchecked/switch:translate-x-0 group-data-unchecked/switch:bg-muted-foreground motion-reduce:transition-none"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
