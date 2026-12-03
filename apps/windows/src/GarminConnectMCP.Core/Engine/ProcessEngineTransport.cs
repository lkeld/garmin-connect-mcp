using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.Engine;

/// <summary>
/// Runs the engine as a child process: <c>&lt;engine&gt; app &lt;action&gt;</c>, one JSON object on stdin,
/// one JSON line on stdout. stdin may contain a password, so it is never logged or kept.
/// </summary>
public sealed class ProcessEngineTransport : IEngineTransport
{
    private const int StderrTailLength = 4000;
    private static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonElement NullElement = JsonDocument.Parse("null").RootElement.Clone();

    private readonly IReadOnlyDictionary<string, string?> _environment;
    private readonly IAppLog _log;

    public ProcessEngineTransport(EngineLocation location, IAppLog? log = null, IReadOnlyDictionary<string, string?>? environment = null)
    {
        Location = location ?? throw new ArgumentNullException(nameof(location));
        _log = log ?? NullLog.Instance;
        _environment = environment ?? new Dictionary<string, string?>();
    }

    public EngineLocation Location { get; }

    public async Task<JsonElement> InvokeAsync(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(action);
        cancellationToken.ThrowIfCancellationRequested();
        if (!File.Exists(Location.FileName))
        {
            _log.Error($"engine {action}: not found at {Location.FileName}");
            throw new EngineException(EngineErrorCodes.EngineMissing,
                $"Garmin Connect MCP is missing one of its parts ({Path.GetFileName(Location.FileName)}). Reinstall the app to fix this.");
        }

        using var process = new Process { StartInfo = CreateStartInfo(action) };
        var stopwatch = Stopwatch.StartNew();
        try
        {
            process.Start();
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or IOException)
        {
            _log.Error($"engine {action}: could not start", exception);
            throw new EngineException(EngineErrorCodes.EngineCrashed,
                "Windows couldn't start the Garmin Connect MCP engine. Reinstall the app, or check whether antivirus software blocked it.",
                exception.Message, exception);
        }

        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        linked.CancelAfter(timeout);
        var token = linked.Token;
        var stdoutTask = process.StandardOutput.ReadToEndAsync(token);
        var stderrTask = process.StandardError.ReadToEndAsync(token);
        string stdout;
        string stderr;
        try
        {
            await WriteInputAsync(process, input, token).ConfigureAwait(false);
            await process.WaitForExitAsync(token).ConfigureAwait(false);
            stdout = await stdoutTask.ConfigureAwait(false);
            stderr = await stderrTask.ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            Kill(process);
            Observe(stdoutTask, stderrTask);
            _log.Warn($"engine {action}: timed out after {stopwatch.ElapsedMilliseconds} ms");
            throw new EngineException(EngineErrorCodes.EngineTimeout,
                "Garmin Connect MCP took too long to respond. Check your internet connection and try again.");
        }
        catch (OperationCanceledException)
        {
            Kill(process);
            Observe(stdoutTask, stderrTask);
            _log.Info($"engine {action}: cancelled");
            throw;
        }
        catch (IOException exception)
        {
            Kill(process);
            Observe(stdoutTask, stderrTask);
            _log.Error($"engine {action}: pipe failure", exception);
            throw new EngineException(EngineErrorCodes.EngineCrashed,
                "Garmin Connect MCP stopped unexpectedly. Try again; if it keeps happening, reinstall the app.", exception.Message, exception);
        }

        var elapsed = stopwatch.ElapsedMilliseconds;
        if (process.ExitCode != 0)
        {
            _log.Error($"engine {action}: exited with code {process.ExitCode} after {elapsed} ms; stderr: {Tail(stderr)}");
            throw new EngineException(EngineErrorCodes.EngineCrashed,
                "Garmin Connect MCP stopped unexpectedly. Try again; if it keeps happening, reinstall the app.", Tail(stderr));
        }

        try
        {
            var result = ParseResponse(stdout);
            _log.Info($"engine {action}: ok ({elapsed} ms)");
            return result;
        }
        catch (EngineException exception)
        {
            _log.Warn($"engine {action}: {exception.Code} ({elapsed} ms)");
            throw;
        }
    }

    /// <summary>Parses the engine's single response line (the last line that looks like JSON).</summary>
    public static JsonElement ParseResponse(string stdout)
    {
        var line = LastJsonLine(stdout);
        if (line is null) throw InvalidResponse("The engine did not answer.");
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(line);
        }
        catch (JsonException exception)
        {
            throw InvalidResponse(exception.Message);
        }

        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("ok", out var ok) || ok.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            {
                throw InvalidResponse("The engine answer has no \"ok\" field.");
            }

            if (ok.GetBoolean())
            {
                return root.TryGetProperty("result", out var result) ? result.Clone() : NullElement;
            }

            var code = "error";
            var message = "Something went wrong. Please try again.";
            if (root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.Object)
            {
                if (error.TryGetProperty("code", out var codeElement) && codeElement.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(codeElement.GetString()))
                {
                    code = codeElement.GetString()!;
                }

                if (error.TryGetProperty("message", out var messageElement) && messageElement.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(messageElement.GetString()))
                {
                    message = messageElement.GetString()!;
                }
            }

            throw new EngineException(code, message);
        }
    }

    private ProcessStartInfo CreateStartInfo(string action)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = Location.FileName,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
        };
        var directory = Path.GetDirectoryName(Location.FileName);
        if (!string.IsNullOrEmpty(directory) && Directory.Exists(directory)) startInfo.WorkingDirectory = directory;
        foreach (var argument in Location.PrefixArguments) startInfo.ArgumentList.Add(argument);
        startInfo.ArgumentList.Add("app");
        startInfo.ArgumentList.Add(action);
        foreach (var (name, value) in _environment)
        {
            if (value is null) startInfo.Environment.Remove(name);
            else startInfo.Environment[name] = value;
        }

        return startInfo;
    }

    private static async Task WriteInputAsync(Process process, JsonObject? input, CancellationToken token)
    {
        var writer = process.StandardInput;
        try
        {
            if (input is not null)
            {
                // ToJsonString escapes non-ASCII characters, so passwords survive any console code page.
                await writer.WriteAsync(input.ToJsonString().AsMemory(), token).ConfigureAwait(false);
                await writer.FlushAsync(token).ConfigureAwait(false);
            }
        }
        catch (IOException)
        {
            // The engine exited before reading its input; the exit code and output explain why.
        }
        finally
        {
            try
            {
                writer.Close();
            }
            catch (IOException)
            {
                // Same as above: nothing left to close.
            }
        }
    }

    private static string? LastJsonLine(string output)
    {
        if (string.IsNullOrWhiteSpace(output)) return null;
        var lines = output.Split('\n');
        for (var index = lines.Length - 1; index >= 0; index--)
        {
            var line = lines[index].Trim();
            if (line.StartsWith('{')) return line;
        }

        return null;
    }

    private static EngineException InvalidResponse(string details) =>
        new(EngineErrorCodes.InvalidResponse, "Garmin Connect MCP gave an unexpected answer. Try again; if it keeps happening, reinstall the app.", details);

    private static string Tail(string text) =>
        text.Length <= StderrTailLength ? text.Trim() : text[^StderrTailLength..].Trim();

    private static void Kill(Process process)
    {
        try
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
        }
        catch (Exception exception) when (exception is InvalidOperationException or Win32Exception or NotSupportedException)
        {
            // Already gone.
        }
    }

    private static void Observe(params Task[] tasks)
    {
        foreach (var task in tasks)
        {
            _ = task.ContinueWith(static completed => _ = completed.Exception, CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }
    }
}
