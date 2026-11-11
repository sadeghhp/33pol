using System.Text;
using Pol33.Core.Usage;

namespace Pol33.Core.Tests.Usage;

public sealed class SpeechUsageParserTests
{
    private static byte[] Utf8(string s) => Encoding.UTF8.GetBytes(s);

    [Fact]
    public void Listen_BillsWholeSecondsRoundedUp()
    {
        var usage = SpeechUsageParser.ParseListenResponse(Utf8(
            """{"metadata":{"request_id":"r1","duration":25.2,"channels":1,"models":["m"],"model_info":{"m":{"name":"nova-3"}}},"results":{"channels":[]}}"""));

        usage.Kind.Should().Be(UsageParseKind.Split);
        usage.PromptTokens.Should().Be(26);
        usage.CompletionTokens.Should().Be(0);
    }

    [Fact]
    public void Listen_BillsEveryChannel()
    {
        SpeechUsageParser.ParseListenResponse(Utf8("""{"metadata":{"duration":10.0,"channels":2}}"""))
            .PromptTokens.Should().Be(20);
    }

    /// <summary>
    /// A long transcript outgrows the kept head. Metadata comes first, so the cut-off head is
    /// still enough.
    /// </summary>
    [Fact]
    public void Listen_ReadsMetadataFromATruncatedBody()
    {
        var full = """{"metadata":{"duration":61.5,"channels":1},"results":{"channels":[{"alternatives":[{"transcript":"hello world and a lot more""";

        SpeechUsageParser.ParseListenResponse(Utf8(full)).PromptTokens.Should().Be(62);
    }

    [Fact]
    public void Listen_FindsMetadataAfterOtherMembers()
    {
        SpeechUsageParser.ParseListenResponse(Utf8("""{"results":{"x":[1,2]},"metadata":{"duration":3}}"""))
            .PromptTokens.Should().Be(3);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("""{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}""")]
    [InlineData("""{"metadata":{"channels":1}}""")]
    [InlineData("""{"metadata":{"duration":-1}}""")]
    [InlineData("""{"results":{"metadata":{"duration":5}}}""")]
    public void Listen_WithoutADuration_IsNotBilled(string body)
    {
        SpeechUsageParser.ParseListenResponse(Utf8(body)).HasUsage.Should().BeFalse();
    }

    [Theory]
    [InlineData("42", 42)]
    [InlineData(null, 0)]
    [InlineData("", 0)]
    [InlineData("-3", 0)]
    [InlineData("abc", 0)]
    public void Speak_ReadsDeepgramsCharacterCount(string? header, long expected)
    {
        var usage = SpeechUsageParser.FromSpeakCharacterCount(header);
        usage.PromptTokens.Should().Be(expected);
        usage.HasUsage.Should().Be(expected > 0);
    }

    [Fact]
    public void Speak_CountsCharactersNotBytes()
    {
        // Persian letters are two bytes each in UTF-8; Deepgram bills them as one character.
        SpeechUsageParser.FromSpeakRequestBody(Utf8("""{"text":"سلام دنیا"}""")).PromptTokens.Should().Be(9);
    }

    [Theory]
    [InlineData("""{"text":""}""")]
    [InlineData("""{"other":"x"}""")]
    [InlineData("""not json""")]
    public void Speak_WithoutText_IsNotBilled(string body)
    {
        SpeechUsageParser.FromSpeakRequestBody(Utf8(body)).HasUsage.Should().BeFalse();
    }

    [Fact]
    public void Synthesis_CountsTheInputCharacters()
    {
        SpeechUsageParser.FromSynthesisRequestBody(Utf8("""{"model":"google/gemini-3.8-flash-tts","input":"سلام دنیا","voice":"Kore"}"""))
            .PromptTokens.Should().Be(9);
    }

    [Fact]
    public void Synthesis_CountsEveryTurnOfAMultiSpeakerInput()
    {
        SpeechUsageParser.FromSynthesisRequestBody(Utf8("""{"input":[{"speaker":"a","text":"hi"},{"speaker":"b","text":"there"},"!"]}"""))
            .PromptTokens.Should().Be(8);
    }

    [Theory]
    [InlineData("""{"text":"the Deepgram field"}""")]
    [InlineData("""{"input":""}""")]
    [InlineData("""{"input":42}""")]
    [InlineData("not json")]
    public void Synthesis_WithoutInputText_IsNotBilled(string body)
    {
        SpeechUsageParser.FromSynthesisRequestBody(Utf8(body)).HasUsage.Should().BeFalse();
    }
}
