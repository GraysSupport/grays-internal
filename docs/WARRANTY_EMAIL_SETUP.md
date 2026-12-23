# Setting up warranty email alerts

The portal emails a staff member when a warranty ticket is assigned to them, including by themselves. Emails go out through
Microsoft 365, from one mailbox. Customers are never emailed. Until this is finished everything else works, and
alerts show in the portal only.

**Who does what:** you choose the mailbox and do Part 3 and Part 4. Your Microsoft 365 administrator does Parts 1 and 2
(they need to be in the Exchange *Organization Management* group).

## Part 1: the mailbox

Use a mailbox that already exists, or create a shared one such as "Grays Portal". Staff will see it as the sender, so
don't use a person's own mailbox. If Microsoft refuses to send from a shared mailbox in Part 4, give that mailbox a licence.

## Part 2: allow the portal to send from that mailbox only

The portal already has a Microsoft app called **Grays Portal - Dispatch Evidence**. It is allowed to use one SharePoint
site and nothing else. This adds one more thing: sending as one mailbox.

> **Do not add the "Mail.Send" permission to the app in Entra.** That would let the portal send as *anyone* in the
> company, and it cancels the one-mailbox limit below. The limit is set in Exchange instead.

1. In the Entra admin centre open **Enterprise applications** (not "App registrations", which shows a different Object ID),
   choose **Grays Portal - Dispatch Evidence**, and copy its **Application ID** and **Object ID**.
2. Open PowerShell and connect to Exchange Online (the first line is only needed once per computer):

   ```powershell
   Install-Module ExchangeOnlineManagement -Scope CurrentUser
   Connect-ExchangeOnline
   ```
3. Tell Exchange about the app (paste in the two IDs):

   ```powershell
   New-ServicePrincipal -AppId "<Application ID>" -ObjectId "<Object ID>" -DisplayName "Grays Portal"
   ```
4. Create a limit that contains only the alerts mailbox. This uses the mailbox's own ID, because Microsoft advises against
   filtering by address (it can match a second address too):

   ```powershell
   New-ManagementScope -Name "Grays Portal alerts mailbox" -RecipientRestrictionFilter "ExchangeGuid -eq '$((Get-Mailbox '<mailbox address>').ExchangeGuid)'"
   ```
5. Allow sending, inside that limit:

   ```powershell
   New-ManagementRoleAssignment -App "<Object ID>" -Role "Application Mail.Send" -CustomResourceScope "Grays Portal alerts mailbox"
   ```
6. Check it. The first command should show **InScope: True**, the second (any other mailbox) **InScope: False**:

   ```powershell
   Test-ServicePrincipalAuthorization -Identity "<Object ID>" -Resource "<mailbox address>" | Format-Table
   Test-ServicePrincipalAuthorization -Identity "<Object ID>" -Resource "<someone else's address>" | Format-Table
   ```

Microsoft can take between 30 minutes and 2 hours to apply this to the portal, even when the check already passes.

## Part 3: switch it on in Vercel

After the warranty tickets are live: Vercel → **grays-internal** → Settings → Environment Variables. Add these to
**Production only**:

| Name | Value |
|---|---|
| `MS_ALERT_MAILBOX` | the mailbox address |
| `PORTAL_URL` | `https://internal.graysfitness.com.au` |
| `WARRANTY_EMAILS` | `true` |

The Microsoft login (`MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`) is already there for dispatch photos. Then
redeploy Production, because Vercel only picks up new settings on a new deployment.

## Part 4: test it

1. Sign in as a superadmin and open **Warranty & service**. At the bottom it says **Email alerts to staff: on**. If it says
   off, it also says what is missing.
2. Press **Send me a test**. The email arrives at your login's address.
3. If it says **Microsoft refused it**, the message shows Microsoft's reason. "Access is denied" soon after Part 2 usually
   means waiting up to 2 hours; after that, repeat the check in Part 2 step 6.

## Good to know

- To switch alerts off, set `WARRANTY_EMAILS` to `false` and redeploy. Nothing new is saved up while they are off.
- An email that fails is tried again up to 5 times, at least an hour apart, and dropped after 6 days. The ticket itself is never affected.
- The app's client secret expires (24 months at most). When it does, both alerts and dispatch photos stop until it is
  renewed.
- The email includes the ticket's title, so keep phone numbers and addresses out of titles.
- Preview copies of the portal never send email.

Microsoft's instructions, checked 23 Dec 2026:
https://learn.microsoft.com/en-us/powershell/exchange/recipientfilter-properties
https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac
