"use client"

import * as React from "react"
import type { Label as LabelPrimitive } from "radix-ui"
import { Slot } from "radix-ui"
import {
  Controller,
  FormProvider,
  useFormContext,
  useFormState,
  type ControllerProps,
  type FieldPath,
  type FieldValues,
  type UseFormReturn,
} from "react-hook-form"

import { cn } from "@/lib/utils"
import { Label } from "@/components/ui/label"
import { useTranslations } from "use-intl"
import { FormErrorSummaryView, type FormErrorSummaryProps } from "./form-error-summary"

const Form = FormProvider

type FormFieldContextValue<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
> = {
  name: TName
  required: boolean
}

const FormFieldContext = React.createContext<FormFieldContextValue | undefined>(undefined)

type FormFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
> = ControllerProps<TFieldValues, TName> & {
  required?: boolean
}

const FormField = <
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>({ required = false, ...props }: FormFieldProps<TFieldValues, TName>) => {
  return (
    <FormFieldContext.Provider value={{ name: props.name, required }}>
      <Controller {...props} />
    </FormFieldContext.Provider>
  )
}

function requireContext<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new Error(message)
  return value
}

const useFormField = () => {
  const fieldContext = requireContext(
    React.useContext(FormFieldContext),
    "useFormField should be used within <FormField>",
  )
  const itemContext = requireContext(
    React.useContext(FormItemContext),
    "useFormField should be used within <FormItem>",
  )
  const formContext = requireContext(
    useFormContext() as UseFormReturn | null,
    "useFormField should be used within <Form>",
  )
  const { getFieldState } = formContext
  const formState = useFormState({ name: fieldContext.name })
  const fieldState = getFieldState(fieldContext.name, formState)

  const { id } = itemContext

  return {
    id,
    name: fieldContext.name,
    required: fieldContext.required,
    formItemId: `${id}-form-item`,
    formDescriptionId: `${id}-form-item-description`,
    formMessageId: `${id}-form-item-message`,
    ...fieldState,
  }
}

type FormItemContextValue = {
  id: string
}

const FormItemContext = React.createContext<FormItemContextValue | undefined>(undefined)

function FormItem({ className, ...props }: React.ComponentProps<"div">) {
  const id = React.useId()

  return (
    <FormItemContext.Provider value={{ id }}>
      <div
        data-slot="form-item"
        className={cn("grid gap-2", className)}
        {...props}
      />
    </FormItemContext.Provider>
  )
}

function FormLabel({
  className,
  children,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  const { error, formItemId, required } = useFormField()
  const t = useTranslations("form")

  return (
    <Label
      data-slot="form-label"
      data-error={!!error}
      className={cn("data-[error=true]:text-destructive-emphasis", className)}
      htmlFor={formItemId}
      {...props}
    >
      {children}
      {required ? (
        <>
          <span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span>
          <span className="sr-only">{t("required")}</span>
        </>
      ) : null}
    </Label>
  )
}

function FormControl({ ...props }: React.ComponentProps<typeof Slot.Root>) {
  const { error, formItemId, formDescriptionId, formMessageId, name, required } = useFormField()

  return (
    <Slot.Root
      data-slot="form-control"
      data-form-field-name={name}
      id={formItemId}
      aria-describedby={
        !error
          ? `${formDescriptionId}`
          : `${formDescriptionId} ${formMessageId}`
      }
      aria-invalid={!!error}
      aria-required={required || undefined}
      aria-errormessage={error ? formMessageId : undefined}
      {...props}
    />
  )
}

function FormDescription({ className, ...props }: React.ComponentProps<"p">) {
  const { formDescriptionId } = useFormField()

  return (
    <p
      data-slot="form-description"
      id={formDescriptionId}
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

function FormMessage({ className, ...props }: React.ComponentProps<"p">) {
  const { error, formMessageId } = useFormField()
  const body = error ? String(error?.message || "") : props.children

  if (!body) {
    return null
  }

  return (
    <p
      data-slot="form-message"
      id={formMessageId}
      className={cn("text-destructive-emphasis text-sm", className)}
      {...props}
    >
      {body}
    </p>
  )
}

function ConnectedFormErrorSummary(props: Omit<FormErrorSummaryProps, "errors">) {
  const form = requireContext(
    useFormContext() as UseFormReturn | null,
    "FormErrorSummary should be used within <Form> or receive errors",
  )
  const { errors } = useFormState({ control: form.control })
  return <FormErrorSummaryView {...props} errors={errors} />
}

function FormErrorSummary({ errors, ...props }: FormErrorSummaryProps) {
  return errors === undefined
    ? <ConnectedFormErrorSummary {...props} />
    : <FormErrorSummaryView {...props} errors={errors} />
}

export type { FormErrorSummaryProps }

export {
  useFormField,
  Form,
  FormItem,
  FormLabel,
  FormControl,
  FormDescription,
  FormMessage,
  FormField,
  FormErrorSummary,
}
